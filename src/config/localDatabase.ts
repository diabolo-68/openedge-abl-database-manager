/**
 * Files of a database on the machine (or container) where the extension runs: PROMON reads its shared memory, the
 * log viewer reads its .lg, start / stop and analysis run proserve / proshut / proutil on it. Pure (unit tested).
 */
import * as os from 'node:os';
import { pathFor, platformPath } from './projectConfig';

/** Value of a startup parameter in a connect string, e.g. connectOption('-db x -H h', 'H') = 'h' */
export function connectOption(connect: string, name: string): string | undefined {
  const m = new RegExp(`(?:^|\\s)-${name}\\s+("[^"]+"|'[^']+'|\\S+)`).exec(connect);
  return m ? m[1].replace(/^["']|["']$/g, '') : undefined;
}

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1', os.hostname().toLowerCase()]);

/** true when the host is this machine (or no host: a local connection) */
export function isLocalHost(host: string | undefined): boolean {
  return !host || LOCAL_HOSTS.has(host.toLowerCase());
}

export interface LocalDatabase {
  platform: NodeJS.Platform;
  /** connect string of the project (-db, -H, -S) */
  connect: string;
  /** project root: relative -db paths resolve from here */
  rootDir: string;
  /** PDBNAME of the connected database (absolute path on the database machine), when connected */
  physicalName?: string;
}

/**
 * Path of the database without its .db extension (e.g. /work/db/s2k). Throws for a database on another machine:
 * `what` names the feature in the message ("PROMON", "The database log", …).
 */
export function localDatabasePath(o: LocalDatabase, what: string): string {
  const host = connectOption(o.connect, 'H');
  if (!isLocalHost(host)) throw new Error(`${what}: ${host} is another machine (the database server). Use the database monitor instead.`);
  const db = connectOption(o.connect, 'db');
  const P = pathFor(o.platform);
  // PDBNAME is relative when -db is: the backend runs in the project root, so both resolve from there
  const given = o.physicalName || db;
  if (!given) throw new Error('No database path in the connection (-db)');
  return P.resolve(o.rootDir, platformPath(given, o.platform)).replace(/\.db$/i, '');
}

/** The database log: <database>.lg beside the .db */
export function databaseLogPath(o: LocalDatabase): string {
  return `${localDatabasePath(o, 'The database log')}.lg`;
}
