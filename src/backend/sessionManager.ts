import { createHash } from 'node:crypto';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { dlcFor, propathFor } from '../config/ablExtension';
import { DbConnection, OpenEdgeProject, ResolvedProfile, activeProfile } from '../config/projectConfig';
import { ProjectEntry, ProjectRegistry } from '../config/projectRegistry';
import type { Logger } from '../util/logger';
import { SchemaCache } from '../schema/schemaCache';
import { databaseKey } from '../schema/dbGroups';
import { withCredentials } from '../config/workspaceDatabases';
import type { CredentialStore } from './credentials';
import { AblBackend, DatabaseStatus, RequestOptions } from './backendClient';
import { requireTrust } from '../util/trust';

export type SessionState = 'idle' | 'starting' | 'ready' | 'failed' | 'noRuntime' | 'configError';

export interface DatabaseInfo extends DbConnection {
  status?: DatabaseStatus;
}

/** Signature of everything that requires a backend restart when it changes */
function launchSignature(project: OpenEdgeProject, profile: ResolvedProfile, dlc: string | undefined): string {
  const cfg = vscode.workspace.getConfiguration('ablDbManager');
  return JSON.stringify([
    project.charset,
    profile.name,
    dlc,
    profile.extraParameters,
    profile.buildPath,
    profile.dbConnections,
    profile.procedures,
    cfg.get('hooks.procedure'),
    cfg.get('backend.extraParameters'),
  ]);
}

export interface HooksInfo {
  configured: boolean;
  loaded: boolean;
  file: string;
  error: string;
  hooks: string[];
}

/** The backend session of one OpenEdge project. */
export class ProjectSession implements vscode.Disposable {
  private backend?: AblBackend;
  private _state: SessionState = 'idle';
  private _error?: string;
  private readonly statuses = new Map<string, DatabaseStatus>();
  private readonly emitter = new vscode.EventEmitter<ProjectSession>();
  readonly onDidChange = this.emitter.event;
  private signature = '';
  private starting?: Promise<AblBackend>;
  /** Schema cache of this session's databases */
  readonly schema = new SchemaCache(this);

  constructor(
    public entry: ProjectEntry,
    private readonly ablDir: string,
    private readonly workRoot: string,
    private readonly logger: Logger,
    private readonly credentials?: CredentialStore,
  ) {
    this.signature = this.computeSignature();
    if (entry.error) this.setState('configError', entry.error);
  }

  get id(): string {
    return this.entry.id;
  }
  get project(): OpenEdgeProject | undefined {
    return this.entry.project;
  }
  get profile(): ResolvedProfile | undefined {
    return this.project ? activeProfile(this.project) : undefined;
  }
  get label(): string {
    return this.project?.name ?? path.basename(this.id);
  }
  get state(): SessionState {
    return this._state;
  }
  get error(): string | undefined {
    return this._error;
  }
  get dlc(): string | undefined {
    return this.profile ? dlcFor(this.profile) : undefined;
  }
  get proversion(): string | undefined {
    return this.backend?.hello?.proversion;
  }
  get logFile(): string | undefined {
    return this.backend?.logFile;
  }
  /** Process id of the running backend (diagnostics, tests) */
  get backendPid(): number | undefined {
    return this.backend?.pid;
  }

  private hooksInfo?: { backend: AblBackend; info: Promise<HooksInfo> };

  /** State of the customisation hooks of this session (cached per backend process) */
  async hooks(): Promise<HooksInfo> {
    if (!vscode.workspace.getConfiguration('ablDbManager').get<string>('hooks.procedure')) {
      return { configured: false, loaded: false, file: '', error: '', hooks: [] };
    }
    const backend = await this.ensureStarted();
    if (this.hooksInfo?.backend !== backend) {
      const info = backend.request<HooksInfo>('hooks.info');
      this.hooksInfo = { backend, info };
      info.catch(() => {
        if (this.hooksInfo?.info === info) this.hooksInfo = undefined;
      });
    }
    return this.hooksInfo.info;
  }

  /** Re-evaluates settings that need a restart (hooks, backend parameters) */
  async configurationChanged(): Promise<void> {
    await this.update(this.entry);
  }

  private computeSignature(): string {
    return this.project && this.profile ? launchSignature(this.project, this.profile, this.dlc) : String(this.entry.error);
  }

  databases(): DatabaseInfo[] {
    return (this.profile?.dbConnections ?? []).map((c) => ({ ...c, status: this.statuses.get(c.name) }));
  }

  database(name: string): DatabaseInfo | undefined {
    return this.databases().find((d) => d.name.toLowerCase() === name.toLowerCase());
  }

  private readonly tenants = new Map<string, string>();
  private readonly releasedTo = new Map<string, string>();
  private readonly monitorWarnings = new Map<string, string[]>();

  /** Threshold warnings of an open database monitor (shown in the tree) */
  warningsOf(db: string): string[] {
    return this.monitorWarnings.get(db.toLowerCase()) ?? [];
  }

  setMonitorWarnings(db: string, warnings: string[]): void {
    const before = JSON.stringify(this.warningsOf(db));
    if (warnings.length) this.monitorWarnings.set(db.toLowerCase(), warnings);
    else this.monitorWarnings.delete(db.toLowerCase());
    if (before !== JSON.stringify(warnings)) this.emitter.fire(this);
  }

  /** Tool (e.g. "Data Dictionary") that uses a single-user database released by the backend */
  releasedFor(db: string): string | undefined {
    return this.releasedTo.get(db.toLowerCase());
  }

  setReleased(db: string, tool: string | undefined): void {
    if (tool) this.releasedTo.set(db.toLowerCase(), tool);
    else this.releasedTo.delete(db.toLowerCase());
    this.emitter.fire(this);
  }

  /** Effective tenant set from ABL Database Manager (undefined: not multi-tenant / never set) */
  tenantOf(db: string): string | undefined {
    return this.tenants.get(db.toLowerCase());
  }

  setTenantOf(db: string, tenant: string): void {
    this.tenants.set(db.toLowerCase(), tenant);
    this.emitter.fire(this);
  }

  /** Key of the stored credentials of a database: the physical database, else project + name */
  credentialKey(db: string): string {
    const d = this.database(db);
    return (d && this.project && databaseKey(d.connect, this.project.rootDir)) ?? `${this.id}|${db}`.toLowerCase();
  }

  hasCredentials(db: string): boolean {
    return !!this.credentials?.has(this.credentialKey(db));
  }

  /** Connect string sent to OpenEdge: with -U / -P when credentials are stored (never written to a file of the project) */
  async effectiveConnect(db: string): Promise<string> {
    const d = this.database(db);
    if (!d) throw new Error(`unknown database ${db}`);
    const c = await this.credentials?.get(this.credentialKey(db));
    return c ? withCredentials(d.connect, c.user, c.password) : d.connect;
  }

  /** Read-only: global setting, -RO connection, or read-only database restriction */
  isReadOnly(db: string): boolean {
    if (vscode.workspace.getConfiguration('ablDbManager').get<boolean>('readOnly')) return true;
    const d = this.database(db);
    return !!(d?.readOnly || d?.status?.readOnly);
  }

  private setState(s: SessionState, error?: string): void {
    this._state = s;
    this._error = error;
    this.emitter.fire(this);
  }

  /** Called when openedge-project.json / profile.json changed */
  async update(entry: ProjectEntry): Promise<void> {
    this.entry = entry;
    const sig = this.computeSignature();
    if (sig === this.signature) return;
    this.signature = sig;
    this.logger.info(`configuration of ${this.label} changed, restarting backend`);
    await this.stop();
    if (entry.error) this.setState('configError', entry.error);
    else this.setState('idle');
  }

  ensureStarted(): Promise<AblBackend> {
    if (this.backend && this.backend.state === 'ready') return Promise.resolve(this.backend);
    if (!this.starting) {
      this.starting = this.doStart().finally(() => (this.starting = undefined));
    }
    return this.starting;
  }

  private async doStart(): Promise<AblBackend> {
    requireTrust(vscode.workspace.isTrusted, 'start the OpenEdge backend');
    const project = this.project;
    const profile = this.profile;
    if (!project || !profile) {
      this.setState('configError', this.entry.error ?? 'invalid project');
      throw new Error(this.entry.error ?? 'invalid openedge-project.json');
    }
    const dlc = this.dlc;
    if (!dlc) {
      const msg = `No OpenEdge runtime for oeversion '${profile.oeversion ?? '?'}': configure abl.configuration.runtimes (OpenEdge ABL extension settings)`;
      this.setState('noRuntime', msg);
      throw new Error(msg);
    }
    // A backend that is not running (crashed, killed by the watchdog) is replaced, not restarted: its options hold
    // the connect strings of its first start, with credentials that may have been changed or forgotten since.
    if (this.backend && this.backend.state !== 'ready') {
      const old = this.backend;
      this.backend = undefined;
      await old.stop().catch(() => undefined);
    }
    if (!this.backend) {
      const cfg = vscode.workspace.getConfiguration('ablDbManager');
      const hooks = cfg.get<string>('hooks.procedure') || undefined;
      this.backend = new AblBackend({
        dlc,
        cwd: project.rootDir,
        ablDir: this.ablDir,
        workDir: path.join(this.workRoot, createHash('sha1').update(this.id).digest('hex').slice(0, 12)),
        propath: await propathFor(project, profile, dlc),
        databases: await Promise.all(profile.dbConnections.map(async (d) => ({ name: d.name, connect: await this.effectiveConnect(d.name), aliases: d.aliases }))),
        procedures: profile.procedures,
        charset: project.charset,
        projectExtraParameters: profile.extraParameters,
        userExtraParameters: cfg.get<string>('backend.extraParameters'),
        timeoutSeconds: cfg.get<number>('backend.requestTimeout') ?? 60,
        hooksProcedure: hooks ? path.resolve(project.rootDir, hooks) : undefined,
        logger: this.logger,
      });
      this.backend.on('state', (s) => {
        if (s === 'failed' && this._state === 'ready') this.setState('failed', 'backend stopped unexpectedly');
      });
    }
    this.setState('starting');
    try {
      const hello = await this.backend.start();
      this.statuses.clear();
      for (const d of hello.databases) this.statuses.set(d.name, d);
      this.logger.info(`backend for ${this.label} ready (OpenEdge ${hello.proversion})`);
      this.setState('ready');
      return this.backend;
    } catch (e) {
      this.setState('failed', (e as Error).message);
      throw e;
    }
  }

  /**
   * A separate backend session connected to one database only (e.g. the database monitor, so its regular polling
   * never waits behind a query of the data panels). The caller stops it. Not possible for single-user databases.
   */
  async createSideBackend(db: string, purpose: string): Promise<AblBackend> {
    requireTrust(vscode.workspace.isTrusted, 'start the OpenEdge backend');
    const project = this.project;
    const profile = this.profile;
    const dlc = this.dlc;
    if (!project || !profile || !dlc) throw new Error(this.entry.error ?? 'the project has no OpenEdge runtime');
    const conn = profile.dbConnections.find((d) => d.name.toLowerCase() === db.toLowerCase());
    if (!conn) throw new Error(`unknown database ${db}`);
    const cfg = vscode.workspace.getConfiguration('ablDbManager');
    const backend = new AblBackend({
      dlc,
      cwd: project.rootDir,
      ablDir: this.ablDir,
      workDir: path.join(this.workRoot, createHash('sha1').update(`${this.id}|${purpose}|${db}`).digest('hex').slice(0, 12)),
      propath: [],
      databases: [{ name: conn.name, connect: await this.effectiveConnect(conn.name), aliases: [] }],
      charset: project.charset,
      projectExtraParameters: profile.extraParameters,
      userExtraParameters: cfg.get<string>('backend.extraParameters'),
      timeoutSeconds: cfg.get<number>('backend.requestTimeout') ?? 60,
      logger: this.logger,
    });
    const hello = await backend.start();
    const st = hello.databases.find((d) => d.name === conn.name);
    if (!st?.connected) {
      await backend.stop();
      throw new Error(`${purpose}: cannot connect ${db}: ${st?.error ?? 'unknown error'}`);
    }
    return backend;
  }

  async request<T = unknown>(method: string, params: Record<string, unknown> = {}, opts?: RequestOptions): Promise<T> {
    const b = await this.ensureStarted();
    return b.request<T>(method, params, opts);
  }

  async connectDb(name: string): Promise<DatabaseStatus> {
    const db = this.database(name);
    if (!db) throw new Error(`unknown database ${name}`);
    const st = await this.request<DatabaseStatus>('session.connect', { name: db.name, connect: await this.effectiveConnect(db.name), aliases: db.aliases });
    this.statuses.set(db.name, st);
    this.schema.clear(db.name);
    this.emitter.fire(this);
    return st;
  }

  async disconnectDb(name: string): Promise<void> {
    await this.request('session.disconnect', { name });
    const st = this.statuses.get(name);
    this.statuses.set(name, { ...(st ?? { name }), connected: false, error: undefined });
    this.emitter.fire(this);
  }

  async restart(): Promise<void> {
    await this.stop();
    await this.ensureStarted();
  }

  async stop(): Promise<void> {
    const b = this.backend;
    this.backend = undefined;
    this.hooksInfo = undefined;
    this.tenants.clear();
    this.statuses.clear();
    this.schema.clear();
    if (b) await b.stop();
    if (this._state !== 'configError') this.setState('idle');
  }

  dispose(): void {
    void this.stop();
    this.emitter.dispose();
  }
}

/** One ProjectSession per OpenEdge project of the workspace. */
export class SessionManager implements vscode.Disposable {
  private readonly sessions = new Map<string, ProjectSession>();
  private readonly emitter = new vscode.EventEmitter<ProjectSession | undefined>();
  readonly onDidChange = this.emitter.event;
  private readonly sub: vscode.Disposable;

  constructor(
    private readonly registry: ProjectRegistry,
    private readonly ablDir: string,
    private readonly workRoot: string,
    private readonly logger: Logger,
    private readonly credentials?: CredentialStore,
  ) {
    this.sub = registry.onDidChange((e) => void this.sync(e).catch((err) => this.logger.error(err as Error)));
  }

  list(): ProjectSession[] {
    return [...this.sessions.values()].sort((a, b) => a.label.localeCompare(b.label));
  }

  get(id: string): ProjectSession | undefined {
    return this.sessions.get(id);
  }

  private async sync(changed: ProjectEntry | undefined): Promise<void> {
    if (changed) {
      await this.sessions.get(changed.id)?.update(changed);
      this.emitter.fire(this.sessions.get(changed.id));
      return;
    }
    const ids = new Set(this.registry.list().map((e) => e.id));
    for (const [id, s] of this.sessions) {
      if (!ids.has(id)) {
        s.dispose();
        this.sessions.delete(id);
      }
    }
    for (const entry of this.registry.list()) {
      const existing = this.sessions.get(entry.id);
      if (existing) await existing.update(entry);
      else {
        const s = new ProjectSession(entry, this.ablDir, this.workRoot, this.logger, this.credentials);
        s.onDidChange((x) => this.emitter.fire(x));
        this.sessions.set(entry.id, s);
      }
    }
    this.emitter.fire(undefined);
  }

  async configurationChanged(): Promise<void> {
    await Promise.all(this.list().map((s) => s.configurationChanged()));
  }

  async stopAll(): Promise<void> {
    await Promise.all(this.list().map((s) => s.stop()));
  }

  dispose(): void {
    this.sub.dispose();
    for (const s of this.sessions.values()) s.dispose();
    this.sessions.clear();
    this.emitter.dispose();
  }
}
