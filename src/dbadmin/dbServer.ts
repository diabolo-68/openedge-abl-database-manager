/**
 * Starting and stopping a database server on this machine: which database file, which broker parameters, how to read
 * `proutil -C holder`. Pure (unit tested).
 */
import { connectOption, isLocalHost } from '../config/localDatabase';
import { pathFor, platformPath } from '../config/projectConfig';
import type { WorkspaceDatabaseConfig } from '../config/workspaceDatabases';
import { splitArgs } from '../backend/commandLine';

export type ServerState = 'running' | 'stopped' | 'unknown';

/** `proutil <db> -C holder`: 0 nobody uses the database, 14 single-user session, 16 multi-user server */
export function holderState(code: number | null): ServerState {
  if (code === 0) return 'stopped';
  if (code === 14 || code === 16) return 'running';
  return 'unknown';
}

/** true for a client-server connection to a database on this machine (one that ABL Database Manager can start / stop) */
export function isServerConnection(connect: string): boolean {
  return !!connectOption(connect, 'S') && isLocalHost(connectOption(connect, 'H')) && !/(^|\s)-1(\s|$)/.test(connect);
}

export interface ServerDatabase {
  /** database file without .db */
  dbPath: string;
  host: string;
  port: string;
  /** broker startup parameters (workspace databases of the Project Manager) */
  parameters: string[];
}

export interface ServerLookup {
  platform: NodeJS.Platform;
  name: string;
  connect: string;
  /** project root (relative -db) */
  rootDir: string;
  /** PDBNAME when connected */
  physicalName?: string;
  /** workspace databases of the Project Manager, and the folder their paths are relative to */
  workspaceDatabases?: WorkspaceDatabaseConfig[];
  workspaceRoot?: string;
  exists: (file: string) => boolean;
}

/**
 * The server of a client-server connection on this machine. The database file comes from the connected database, the
 * -db path when the .db is there, or the Project Manager's workspace database with the same port (or name).
 */
export function serverDatabase(o: ServerLookup): ServerDatabase {
  const port = connectOption(o.connect, 'S');
  const host = connectOption(o.connect, 'H') ?? 'localhost';
  if (!port) throw new Error(`${o.name} is not a client-server connection (-S): there is no server to start or stop`);
  if (!isLocalHost(host)) throw new Error(`${o.name}: ${host} is another machine: start and stop its server there`);
  const P = pathFor(o.platform);
  const strip = (f: string) => f.replace(/\.db$/i, '');
  const ws = (o.workspaceDatabases ?? []).find((d) => d.port === port && isLocalHost(d.server)) ?? (o.workspaceDatabases ?? []).find((d) => d.name.toLowerCase() === o.name.toLowerCase());
  const parameters = splitArgs(ws?.parameters);
  if (o.physicalName) return { dbPath: strip(P.resolve(o.rootDir, platformPath(o.physicalName, o.platform))), host, port, parameters };
  const db = connectOption(o.connect, 'db');
  if (db) {
    const candidate = strip(P.resolve(o.rootDir, platformPath(db, o.platform)));
    if (o.exists(`${candidate}.db`)) return { dbPath: candidate, host, port, parameters };
  }
  if (ws && o.workspaceRoot) return { dbPath: strip(P.resolve(o.workspaceRoot, platformPath(ws.path, o.platform))), host, port, parameters };
  throw new Error(
    `The database file of ${o.name} is unknown: connect with -db <path to the .db>, or add the database to the workspace databases of the OpenEdge ABL - Project Manager`,
  );
}

/** _mprosrv arguments */
export function startArgs(s: ServerDatabase): string[] {
  return [s.dbPath, '-H', s.host, '-S', s.port, ...s.parameters];
}

/** _mprshut arguments (-by: no questions, disconnects the users) */
export function stopArgs(s: ServerDatabase): string[] {
  return [s.dbPath, '-by'];
}
