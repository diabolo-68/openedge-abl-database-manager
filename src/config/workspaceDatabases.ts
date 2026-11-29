/**
 * Databases outside the projects:
 *  - the workspace databases of the OpenEdge ABL - Project Manager (.vscode/openedge-workspace-databases.json),
 *  - the "quick connections" of OpenEdge ABL - Database Manager (setting ablDbManager.connections) when that extension is absent.
 * They become synthetic projects, so the tree, the panels, the tools and the monitor work on them unchanged.
 * Pure module (unit tested).
 */
import * as jsonc from 'jsonc-parser';
import { databaseKey } from '../schema/dbGroups';
import { DEFAULT_PROFILE, DbConnection, OpenEdgeProject, ResolvedProfile, isReadOnlyConnect, resolveConfigPath } from './projectConfig';

/** Database of the Project Manager's workspace databases file */
export interface WorkspaceDatabaseConfig {
  name: string;
  path: string;
  server?: string;
  port?: string;
  /** runtime name of abl.configuration.runtimes */
  dlc?: string;
  /** broker startup parameters (_mprosrv) */
  parameters?: string;
}

export interface QuickConnection {
  name: string;
  connect: string;
  /** runtime name (abl.configuration.runtimes); default runtime when empty */
  oeversion?: string;
}

export function parseWorkspaceDatabases(text: string): WorkspaceDatabaseConfig[] {
  const errors: jsonc.ParseError[] = [];
  const data = jsonc.parse(text, errors, { allowTrailingComma: true }) as { databases?: unknown } | undefined;
  if (errors.length || !data || !Array.isArray(data.databases)) return [];
  return data.databases
    .filter((d): d is Record<string, unknown> => !!d && typeof d === 'object' && typeof (d as Record<string, unknown>).name === 'string' && typeof (d as Record<string, unknown>).path === 'string')
    .map((d) => ({
      name: String(d.name),
      path: String(d.path),
      server: typeof d.server === 'string' && d.server ? d.server : undefined,
      port: d.port !== undefined && d.port !== null && String(d.port) ? String(d.port) : undefined,
      dlc: typeof d.dlc === 'string' && d.dlc ? d.dlc : undefined,
      parameters: typeof d.parameters === 'string' && d.parameters.trim() ? d.parameters.trim() : undefined,
    }));
}

function quote(p: string): string {
  return /\s/.test(p) ? `"${p}"` : p;
}

/** Same connect string as the Project Manager builds for its projects: -db <path> [-H <server> -S <port>] */
export function workspaceDbConnect(db: WorkspaceDatabaseConfig, workspaceRoot: string, platform: NodeJS.Platform = process.platform): string {
  let connect = `-db ${quote(resolveConfigPath(workspaceRoot, db.path, platform))}`;
  if (db.server && db.port) connect += ` -H ${db.server} -S ${db.port}`;
  return connect;
}

/** The Project Manager's workspace databases file: absolute as configured, else relative to the workspace root */
export function resolveProjectManagerFile(configured: string | undefined, root: string, platform: NodeJS.Platform = process.platform): string {
  const f = configured || '.vscode/openedge-workspace-databases.json';
  // like the Project Manager: on Windows only a path with a drive letter (or UNC) is absolute, /x is relative
  if (platform === 'win32' && /^[\/](?![\/])/.test(f)) return resolveConfigPath(root, f.slice(1), platform);
  return resolveConfigPath(root, f, platform);
}

function connection(name: string, connect: string): DbConnection {
  return { name, connect, aliases: [], readOnly: isReadOnlyConnect(connect) };
}

export interface SyntheticSource {
  id: string;
  label: string;
  rootDir: string;
  configFile: string;
  oeversion?: string;
  connections: DbConnection[];
}

/** One synthetic project per runtime: the workspace databases that no project uses */
export function workspaceDatabaseSources(dbs: WorkspaceDatabaseConfig[], workspaceRoot: string, file: string, usedKeys: Set<string>): SyntheticSource[] {
  const byRuntime = new Map<string, DbConnection[]>();
  for (const db of dbs) {
    const connect = workspaceDbConnect(db, workspaceRoot);
    const key = databaseKey(connect, workspaceRoot);
    if (key && usedKeys.has(key)) continue; // already shown through a project
    const rt = db.dlc ?? '';
    byRuntime.set(rt, [...(byRuntime.get(rt) ?? []), connection(db.name, connect)]);
  }
  return [...byRuntime.entries()].map(([rt, connections]) => ({
    id: `workspace-databases|${workspaceRoot}|${rt}`,
    label: byRuntime.size > 1 && rt ? `Workspace databases (${rt})` : 'Workspace databases',
    rootDir: workspaceRoot,
    configFile: file,
    oeversion: rt || undefined,
    connections,
  }));
}

export function quickConnectionSources(list: QuickConnection[], workspaceRoot: string, usedKeys: Set<string>): SyntheticSource[] {
  const byRuntime = new Map<string, DbConnection[]>();
  for (const q of list) {
    if (!q?.name || !q?.connect) continue;
    const key = databaseKey(q.connect, workspaceRoot);
    if (key && usedKeys.has(key)) continue;
    const rt = q.oeversion ?? '';
    byRuntime.set(rt, [...(byRuntime.get(rt) ?? []), connection(q.name, q.connect)]);
  }
  return [...byRuntime.entries()].map(([rt, connections]) => ({
    id: `quick-connections|${rt}`,
    label: byRuntime.size > 1 && rt ? `Quick connections (${rt})` : 'Quick connections',
    rootDir: workspaceRoot,
    configFile: '',
    oeversion: rt || undefined,
    connections,
  }));
}

/** OpenEdgeProject built from a synthetic source */
export function syntheticProject(src: SyntheticSource): OpenEdgeProject {
  const profile: ResolvedProfile = {
    name: DEFAULT_PROFILE,
    oeversion: src.oeversion,
    extraParameters: '',
    buildPath: ['.'],
    dbConnections: src.connections,
    procedures: [],
  };
  return { name: src.label, rootDir: src.rootDir, configFile: src.configFile, activeProfile: DEFAULT_PROFILE, profiles: new Map([[DEFAULT_PROFILE, profile]]) };
}

/** Adds -U / -P to a connect string (replacing those already there). Never stored: only sent to the backend. */
export function withCredentials(connect: string, user: string, password: string): string {
  const q = (v: string) => (/[\s"]/.test(v) || v === '' ? `"${v.replace(/"/g, '\\"')}"` : v);
  const cleaned = connect.replace(/(^|\s)-(U|P)\s+("[^"]*"|'[^']*'|\S+)/g, '').replace(/\s+/g, ' ').trim();
  return `${cleaned} -U ${q(user)} -P ${q(password)}`;
}

/** Hides the password of a connect string (logs, tooltips) */
export function maskPassword(connect: string): string {
  return connect.replace(/(^|\s)-P\s+("[^"]*"|'[^']*'|\S+)/g, '$1-P ****');
}

/** Connection errors that mean "wrong or missing user id / password" */
export function needsCredentials(error: string | undefined): boolean {
  return !!error && (/\((710|13710|1640|13603)\)/.test(error) || /userid|password/i.test(error));
}
