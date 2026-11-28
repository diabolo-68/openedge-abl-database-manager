/** How to start PROMON for a database (pure, unit tested) */
import * as path from 'node:path';
import { localDatabasePath } from '../config/localDatabase';
import { inTerminal } from '../tools/toolLauncher';

export interface PromonPlan {
  executable: string;
  args: string[];
  cwd: string;
  dbPath: string;
}

/**
 * PROMON reads the shared memory of the database, so it runs on the machine (or container) where the database is.
 * physicalName: PDBNAME of the connected database (absolute path on the database machine).
 */
export function planPromon(o: { platform: NodeJS.Platform; dlc: string; connect: string; rootDir: string; physicalName?: string; term?: string }): PromonPlan {
  const p = o.platform === 'win32' ? path.win32 : path.posix;
  const clean = localDatabasePath(o, 'PROMON');
  const promon = p.join(o.dlc, 'bin', o.platform === 'win32' ? 'promon.bat' : 'promon');
  return o.platform === 'win32'
    ? { executable: 'cmd.exe', args: ['/d', '/c', promon, clean], cwd: p.dirname(clean), dbPath: clean }
    : { ...inTerminal(o.platform, promon, [clean], o.term), cwd: p.dirname(clean), dbPath: clean };
}
