import { execFileSync } from 'node:child_process';
import * as path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AblBackend } from '../../src/backend/backendClient';
import type { MonitorSample } from '../../src/monitor/types';
import { MemoryLogger } from '../../src/util/logger';
import { createTestDb, repoRoot } from '../support/oe';
import { dlc, workPath } from './fixture';

const work = workPath('integration-monitor-server');
const port = 20000 + Math.floor(Math.random() * 9000);
const bin = (name: string) => path.join(dlc!, 'bin', process.platform === 'win32' ? `${name}.bat` : name);
// output discarded: the database broker keeps inherited pipes open, so execFileSync would wait for ever
const run = (name: string, args: string[]) =>
  execFileSync(bin(name), args, { cwd: work, env: { ...process.env, DLC: dlc }, stdio: 'ignore', shell: process.platform === 'win32', timeout: 90_000 });

function backend(name: string): AblBackend {
  return new AblBackend({
    dlc: dlc!,
    cwd: work,
    ablDir: path.join(repoRoot, 'abl'),
    workDir: path.join(work, name),
    propath: [],
    databases: [{ name: 'srv', connect: `-db srv -H localhost -S ${port}` }],
    timeoutSeconds: 60,
    logger: new MemoryLogger(),
  });
}

describe.skipIf(!dlc)('monitor of a multi-user database from its own session', () => {
  let queries: AblBackend;
  let monitor: AblBackend;

  beforeAll(async () => {
    createTestDb(dlc!, work, 'srv');
    run('proserve', ['srv', '-S', String(port), '-n', '20']);
    queries = backend('queries');
    monitor = backend('monitor');
    await Promise.all([queries.start(), monitor.start()]);
  }, 120_000);

  afterAll(async () => {
    await Promise.all([queries?.stop(), monitor?.stop()]);
    try {
      run('proshut', ['srv', '-by']);
    } catch {
      /* already down */
    }
  }, 120_000);

  it('sees the connected users of the served database', async () => {
    const s = await monitor.request<MonitorSample>('monitor.sample', { db: 'srv', sections: 'users' });
    // the two ABL Database Manager sessions (+ the server / broker processes)
    expect(s.status.users).toBeGreaterThanOrEqual(2);
    expect(s.users!.some((u) => u.type === 'REMC' || u.type === 'SERV' || u.type === 'BROK')).toBe(true);
  });

  it('keeps sampling while the other session runs a long query', async () => {
    const long = queries.request('session.ping', { sleep: 4 }); // busy for 4 s
    const started = Date.now();
    const times: number[] = [];
    for (let i = 0; i < 3; i++) {
      await monitor.request<MonitorSample>('monitor.sample', { db: 'srv' });
      times.push(Date.now() - started);
    }
    await long;
    // three samples long before the 4 s query of the other session ended
    expect(times[2]).toBeLessThan(3000);
  });

  it('counts the record reads of the other session', async () => {
    const a = await monitor.request<MonitorSample>('monitor.sample', { db: 'srv' });
    await queries.request('query.count', { db: 'srv', table: 'OrderLine' });
    const b = await monitor.request<MonitorSample>('monitor.sample', { db: 'srv' });
    expect(b.counters.recReads - a.counters.recReads).toBeGreaterThan(10000);
    expect(b.status.lockTableSize).toBeGreaterThan(0);
  });
});
