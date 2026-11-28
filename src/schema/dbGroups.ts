/**
 * Groups the database connections of several projects by the physical database they point to,
 * so a database shared by many projects appears once in the tree. Pure module (unit tested).
 */
import * as os from 'node:os';
import * as path from 'node:path';

function option(connect: string, name: string): string | undefined {
  const m = new RegExp(`(?:^|\\s)-${name}\\s+("[^"]+"|'[^']+'|\\S+)`, 'i').exec(connect);
  return m ? m[1].replace(/^["']|["']$/g, '') : undefined;
}

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1', os.hostname().toLowerCase()]);

/**
 * Identity of the database a connect string points to:
 *   client-server  -H host -S port      → "tcp:host:port"   (local host names unified)
 *   local          -db path [-1]        → "file:<absolute path without .db>"
 *   anything else (e.g. -pf only)       → undefined: cannot be compared, never grouped
 */
export function databaseKey(connect: string, rootDir: string, platform: NodeJS.Platform = process.platform): string | undefined {
  const db = option(connect, 'db');
  const host = option(connect, 'H');
  const service = option(connect, 'S');
  if (host && service) {
    const h = LOCAL_HOSTS.has(host.toLowerCase()) ? 'localhost' : host.toLowerCase();
    return `tcp:${h}:${service.toLowerCase()}`;
  }
  if (!db || host) return undefined;
  const p = platform === 'win32' ? path.win32 : path.posix;
  let abs = p.resolve(rootDir, db).replace(/\.db$/i, '');
  if (platform === 'win32') abs = abs.replace(/\//g, '\\').toLowerCase();
  return `file:${abs}`;
}

export interface DbMember<S> {
  session: S;
  /** project label */
  project: string;
  profile: string;
  rootDir: string;
  name: string;
  connect: string;
  /** backend ready and this database connected */
  connected: boolean;
  /** backend running (even if this database is not connected) */
  ready: boolean;
}

export interface DbGroup<S> {
  key: string;
  /** logical name shown in the tree (the most used one) */
  name: string;
  /** other logical names used by some projects */
  aliases: string[];
  members: DbMember<S>[];
  /** member used to browse the database */
  primary: DbMember<S>;
}

export function groupDatabases<S>(members: DbMember<S>[]): DbGroup<S>[] {
  const byKey = new Map<string, DbMember<S>[]>();
  members.forEach((m, i) => {
    const key = databaseKey(m.connect, m.rootDir) ?? `unique:${i}:${m.project}:${m.name}`;
    byKey.set(key, [...(byKey.get(key) ?? []), m]);
  });
  const groups: DbGroup<S>[] = [];
  for (const [key, list] of byKey) {
    const sorted = [...list].sort((a, b) => a.project.localeCompare(b.project, undefined, { sensitivity: 'base' }));
    const counts = new Map<string, number>();
    for (const m of sorted) counts.set(m.name, (counts.get(m.name) ?? 0) + 1);
    const name = [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0][0];
    const primary = sorted.find((m) => m.connected) ?? sorted.find((m) => m.ready) ?? sorted[0];
    groups.push({ key, name, aliases: [...counts.keys()].filter((n) => n !== name), members: sorted, primary });
  }
  return groups.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }) || a.key.localeCompare(b.key));
}

/** "devops, OSIV3G, osiv3g-unittests (test)" — non-default profiles in brackets */
export function projectList(members: { project: string; profile: string }[]): string {
  return members.map((m) => (m.profile && m.profile !== 'default' ? `${m.project} (${m.profile})` : m.project)).join(', ');
}
