/** How to start PROMON for a database (pure, unit tested) */
import * as os from 'node:os';
import * as path from 'node:path';
import { inTerminal } from '../tools/toolLauncher';

export interface PromonPlan {
  executable: string;
  args: string[];
  cwd: string;
  dbPath: string;
}

function option(connect: string, name: string): string | undefined {
  const m = new RegExp(`(?:^|\\s)-${name}\\s+("[^"]+"|'[^']+'|\\S+)`, 'i').exec(connect);
  return m ? m[1].replace(/^["']|["']$/g, '') : undefined;
}

const LOCAL = new Set(['localhost', '127.0.0.1', '::1', os.hostname().toLowerCase()]);

/**
 * PROMON reads the shared memory of the database, so it runs on the machine (or container) where the database is.
 * physicalName: PDBNAME of the connected database (absolute path on the database machine).
 */
export function planPromon(o: { platform: NodeJS.Platform; dlc: string; connect: string; rootDir: string; physicalName?: string; term?: string }): PromonPlan {
  const host = option(o.connect, 'H');
  if (host && !LOCAL.has(host.toLowerCase())) {
    throw new Error(`PROMON runs on the database server: ${host} is another machine. Use the database monitor instead.`);
  }
  const p = o.platform === 'win32' ? path.win32 : path.posix;
  const db = option(o.connect, 'db');
  const dbPath = o.physicalName || (db ? p.resolve(o.rootDir, db) : undefined);
  if (!dbPath) throw new Error('No database path in the connection (-db)');
  const clean = dbPath.replace(/\.db$/i, '');
  const promon = p.join(o.dlc, 'bin', o.platform === 'win32' ? 'promon.bat' : 'promon');
  return o.platform === 'win32'
    ? { executable: 'cmd.exe', args: ['/d', '/c', promon, clean], cwd: p.dirname(clean), dbPath: clean }
    : { ...inTerminal(o.platform, promon, [clean], o.term), cwd: p.dirname(clean), dbPath: clean };
}
