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

/** A sports2020 copy served by a broker on a random port (SQL and ABL clients: -ServerType BOTH, the default) */
export interface TestServer {
  dir: string;
  db: string;
  port: number;
  stop(): Promise<void>;
}

export async function startTestServer(name: string, dbName = 's2k'): Promise<TestServer> {
  const fs = await import('node:fs');
  const { runOpenEdgeTool, startDetached } = await import('../../src/dbadmin/openedgeProcess');
  const { holderState } = await import('../../src/dbadmin/dbServer');
  const dir = path.join(workDir, name, 'server');
  createTestDb(dlc!, dir, dbName);
  const db = path.join(dir, dbName);
  const port = 23000 + Math.floor(Math.random() * 5000);
  const holder = async () => holderState((await runOpenEdgeTool(dlc!, '_proutil', [db, '-C', 'holder'], { timeoutMs: 20_000 })).code);
  const stop = async () => {
    if (fs.existsSync(`${db}.lk`)) await runOpenEdgeTool(dlc!, '_mprshut', [db, '-by'], { timeoutMs: 120_000 }).catch(() => undefined);
  };
  const broker = startDetached(dlc!, '_mprosrv', [db, '-H', 'localhost', '-S', String(port)], dir);
  let exited: number | null | undefined;
  void broker.exit.then((c) => (exited = c));
  for (let i = 0; i < 120 && (await holder()) !== 'running'; i++) {
    if (exited !== undefined && exited !== 0) throw new Error(`the broker of ${db} ended with code ${exited}`);
    await new Promise((r) => setTimeout(r, 500));
  }
  // the SQL server process starts with the broker: give it a moment to listen
  await new Promise((r) => setTimeout(r, 1000));
  return { dir, db, port, stop };
}
