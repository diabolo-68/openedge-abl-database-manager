import * as path from 'node:path';
import { AblBackend } from '../../src/backend/backendClient';
import { MemoryLogger } from '../../src/util/logger';
import { createTestDb, findDlc, repoRoot, workDir } from '../support/oe';

export const dlc = findDlc();

/** Starts a backend on a fresh sports2020 copy named s2k in test/.work/<name> */
export async function startBackend(name: string, extra: Partial<ConstructorParameters<typeof AblBackend>[0]> = {}): Promise<AblBackend> {
  const work = path.join(workDir, name);
  createTestDb(dlc!, path.join(work, 'db'), 's2k');
  const backend = new AblBackend({
    dlc: dlc!,
    cwd: work,
    ablDir: path.join(repoRoot, 'abl'),
    workDir: path.join(work, 'session'),
    propath: [],
    databases: [{ name: 's2k', connect: '-db db/s2k -1' }],
    timeoutSeconds: 20,
    logger: new MemoryLogger(),
    ...extra,
  });
  await backend.start();
  return backend;
}

export function workPath(name: string, ...p: string[]): string {
  return path.join(workDir, name, ...p);
}
