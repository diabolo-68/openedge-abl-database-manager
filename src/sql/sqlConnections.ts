/**
 * SQL connections of the workspace: one SQL engine (Java process) per database, opened on first use, with its
 * transaction state. Credentials come from ablDbManager.sql.connections (user), the stored SQL credentials, the stored
 * ABL credentials of the database, or the operating system user; a refused login asks for them once.
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as vscode from 'vscode';
import type { CredentialStore, Credentials } from '../backend/credentials';
import type { ProjectSession } from '../backend/sessionManager';
import type { Logger } from '../util/logger';
import { requireTrust } from '../util/trust';
import { JavaChoice, resolveJava, sqlClassPath } from './javaRuntime';
import { ISOLATION_LEVELS, SqlConnectInfo, SqlEngine, SqlError } from './sqlEngine';
import { SQL_CONNECTIONS_SETTING, SqlConnectionSetting, SqlTarget, connectionSetting, sqlTarget } from './sqlTarget';

export interface SqlConnection {
  key: string;
  session: ProjectSession;
  db: string;
  engine: SqlEngine;
  target: SqlTarget;
  info: SqlConnectInfo;
  java: JavaChoice;
  readOnly: boolean;
  autoCommit: boolean;
  /** changes were made since the last commit / rollback (autocommit off) */
  inTransaction: boolean;
}

/** A login refused by the database (wrong user / password, unknown user) */
export function isAuthError(e: unknown): boolean {
  const err = e as SqlError;
  return err?.sqlState === '28000' || /access denied|authentication|invalid (user|password)|not authorized|password/i.test(err?.message ?? '');
}

export function sqlConfig() {
  const cfg = vscode.workspace.getConfiguration('ablDbManager.sql');
  return {
    javaHome: cfg.get<string>('javaHome', ''),
    connections: cfg.get<Record<string, SqlConnectionSetting>>('connections', {}),
    maxRows: Math.max(1, Math.min(100_000, Math.round(Number(cfg.get<number>('maxRows', 1000))) || 1000)),
    queryTimeout: Math.max(0, Math.round(Number(cfg.get<number>('queryTimeout', 0))) || 0),
    autoCommit: cfg.get<boolean>('autoCommit', true),
    isolation: cfg.get<string>('isolationLevel', 'READ COMMITTED'),
    schema: cfg.get<string>('defaultSchema', 'PUB'),
  };
}

export class SqlConnectionManager implements vscode.Disposable {
  private readonly connections = new Map<string, SqlConnection>();
  private readonly opening = new Map<string, Promise<SqlConnection>>();
  private readonly emitter = new vscode.EventEmitter<SqlConnection | undefined>();
  readonly onDidChange = this.emitter.event;

  constructor(
    private readonly helperJar: string,
    private readonly credentials: CredentialStore | undefined,
    private readonly logger: Logger,
  ) {}

  static key(sessionId: string, db: string): string {
    return `${sessionId}|${db}`.toLowerCase();
  }

  /** Key of the SQL credentials of a database (next to its ABL credentials) */
  static credentialKey(session: ProjectSession, db: string): string {
    return `sql|${session.credentialKey(db)}`;
  }

  find(sessionId: string, db: string): SqlConnection | undefined {
    return this.connections.get(SqlConnectionManager.key(sessionId, db));
  }

  all(): SqlConnection[] {
    return [...this.connections.values()];
  }

  /** The open connection, or a new one */
  async get(session: ProjectSession, db: string): Promise<SqlConnection> {
    const key = SqlConnectionManager.key(session.id, db);
    const open = this.connections.get(key);
    if (open?.engine.running) return open;
    if (open) this.connections.delete(key);
    let p = this.opening.get(key);
    if (!p) {
      p = this.open(session, db).finally(() => this.opening.delete(key));
      this.opening.set(key, p);
    }
    return p;
  }

  private async defaultCredentials(session: ProjectSession, db: string, setting?: SqlConnectionSetting): Promise<Credentials> {
    const sql = await this.credentials?.get(SqlConnectionManager.credentialKey(session, db));
    if (sql) return sql;
    const abl = await this.credentials?.get(session.credentialKey(db));
    if (setting?.user) return { user: setting.user, password: abl?.user === setting.user ? abl.password : '' };
    if (abl) return abl;
    return { user: os.userInfo().username, password: '' };
  }

  private async open(session: ProjectSession, db: string): Promise<SqlConnection> {
    requireTrust(vscode.workspace.isTrusted, 'start the SQL engine');
    const conn = session.database(db);
    if (!conn) throw new Error(`Unknown database ${db}`);
    const dlc = session.dlc;
    if (!dlc) throw new Error(`No OpenEdge runtime for ${session.label}: the SQL engine needs the JDBC driver of $DLC/java`);
    const cfg = sqlConfig();
    const setting = connectionSetting(cfg.connections, db);
    const target = sqlTarget(db, conn.connect, setting);
    const java = resolveJava({
      platform: process.platform,
      setting: cfg.javaHome,
      env: process.env,
      dlc,
      exists: (f) => fs.existsSync(f),
      readFile: (f) => {
        try {
          return fs.readFileSync(f, 'utf8');
        } catch {
          return undefined;
        }
      },
    });
    const readOnly = session.isReadOnly(db);
    let creds = await this.defaultCredentials(session, db, setting);
    for (let attempt = 0; ; attempt++) {
      const engine = new SqlEngine({ java: java.java, classPath: sqlClassPath(this.helperJar, dlc, process.platform), logger: this.logger, label: db });
      try {
        const hello = await engine.hello();
        this.logger.info(`SQL engine for ${db}: Java ${hello.javaVersion} (${java.javaHome}, from ${java.source}), ${target.url}`);
        const info = await engine.connect({
          url: target.url,
          user: creds.user,
          password: creds.password,
          readOnly,
          autoCommit: cfg.autoCommit,
          isolation: ISOLATION_LEVELS[cfg.isolation.toUpperCase()] ?? ISOLATION_LEVELS['READ COMMITTED'],
          queryTimeout: cfg.queryTimeout,
          schema: cfg.schema,
        });
        if (attempt > 0) await this.credentials?.set(SqlConnectionManager.credentialKey(session, db), creds);
        const c: SqlConnection = { key: SqlConnectionManager.key(session.id, db), session, db, engine, target, info, java, readOnly, autoCommit: info.autoCommit, inTransaction: false };
        this.connections.set(c.key, c);
        void engine.exited.then(() => {
          if (this.connections.get(c.key) === c) {
            this.connections.delete(c.key);
            this.emitter.fire(undefined);
          }
        });
        this.emitter.fire(c);
        return c;
      } catch (e) {
        await engine.stop();
        if (!isAuthError(e) || attempt > 0) throw e;
        const asked = await this.askCredentials(db, creds.user, (e as Error).message);
        if (!asked) throw e;
        creds = asked;
      }
    }
  }

  private async askCredentials(db: string, user: string, reason: string): Promise<Credentials | undefined> {
    const u = await vscode.window.showInputBox({ title: `SQL login to ${db}`, prompt: `${reason} — SQL user ID`, value: user, ignoreFocusOut: true });
    if (u === undefined) return undefined;
    const p = await vscode.window.showInputBox({ title: `SQL login to ${db}`, prompt: `Password of ${u}`, password: true, ignoreFocusOut: true });
    if (p === undefined) return undefined;
    return { user: u, password: p };
  }

  /** Stores the SQL credentials of a database and closes its connection (the next statement logs in again) */
  async setCredentials(session: ProjectSession, db: string, c: Credentials | undefined): Promise<void> {
    const key = SqlConnectionManager.credentialKey(session, db);
    if (c) await this.credentials?.set(key, c);
    else await this.credentials?.forget(key);
    await this.disconnect(session.id, db);
  }

  /** User ID of the stored SQL (else ABL) credentials of a database */
  async storedUser(session: ProjectSession, db: string): Promise<string | undefined> {
    return (await this.credentials?.get(SqlConnectionManager.credentialKey(session, db)))?.user ?? (await this.credentials?.get(session.credentialKey(db)))?.user;
  }

  markChanged(c: SqlConnection): void {
    this.emitter.fire(c);
  }

  async disconnect(sessionId: string, db: string): Promise<void> {
    const c = this.find(sessionId, db);
    if (!c) return;
    this.connections.delete(c.key);
    await c.engine.stop();
    this.emitter.fire(undefined);
  }

  async disconnectAll(): Promise<void> {
    const all = this.all();
    this.connections.clear();
    await Promise.all(all.map((c) => c.engine.stop()));
    this.emitter.fire(undefined);
  }

  dispose(): void {
    void this.disconnectAll();
    this.emitter.dispose();
  }
}

export { SQL_CONNECTIONS_SETTING };
