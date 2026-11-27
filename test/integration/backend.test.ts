import * as path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AblBackend } from '../../src/backend/backendClient';
import { BackendError, ERR_TIMEOUT, ERR_UNKNOWN_METHOD } from '../../src/backend/protocol';
import { MemoryLogger } from '../../src/util/logger';
import { createTestDb, findDlc, repoRoot, workDir } from '../support/oe';

const dlc = findDlc();
const work = path.join(workDir, 'integration-backend');

describe.skipIf(!dlc)('ABL backend (phase 1)', () => {
  let backend: AblBackend;
  const logger = new MemoryLogger();

  beforeAll(async () => {
    createTestDb(dlc!, path.join(work, 'db'), 's2k');
    backend = new AblBackend({
      dlc: dlc!,
      cwd: work,
      ablDir: path.join(repoRoot, 'abl'),
      workDir: path.join(work, 'session'),
      propath: [],
      databases: [
        { name: 's2k', connect: '-db db/s2k -1', aliases: ['sports'] },
        { name: 'nodb', connect: '-db db/does-not-exist -1' },
      ],
      timeoutSeconds: 5,
      logger,
    });
  });

  afterAll(async () => {
    await backend?.stop();
  });

  it('starts, authenticates and reports database status', async () => {
    const hello = await backend.start();
    expect(backend.state).toBe('ready');
    expect(hello.proversion).toMatch(/^1[1-9]\./);
    const s2k = hello.databases.find((d) => d.name === 's2k');
    expect(s2k?.connected).toBe(true);
    const bad = hello.databases.find((d) => d.name === 'nodb');
    expect(bad?.connected).toBe(false);
    expect(bad?.error).toMatch(/does-not-exist|\(\d+\)/);
  });

  it('answers ping and info', async () => {
    const pong = await backend.request<{ pong: boolean }>('session.ping');
    expect(pong.pong).toBe(true);
    const info = await backend.request<{ databases: { name: string }[]; cpinternal: string }>('session.info');
    expect(info.databases.map((d) => d.name)).toContain('s2k');
    expect(info.cpinternal.toLowerCase()).toBe('utf-8');
  });

  it('handles many concurrent requests in order', async () => {
    const results = await Promise.all(Array.from({ length: 25 }, () => backend.request<{ pong: boolean }>('session.ping')));
    expect(results.every((r) => r.pong)).toBe(true);
  });

  it('maps ABL errors to BackendError with message numbers', async () => {
    const err = await backend.request('session.fail').catch((e) => e);
    expect(err).toBeInstanceOf(BackendError);
    expect((err as BackendError).ablNumbers.length).toBeGreaterThan(0);
  });

  it('rejects unknown methods', async () => {
    const err = (await backend.request('session.nope').catch((e) => e)) as BackendError;
    expect(err.code).toBe(ERR_UNKNOWN_METHOD);
    const err2 = (await backend.request('nolib.x').catch((e) => e)) as BackendError;
    expect(err2.message).toMatch(/Unknown method/);
  });

  it('stops long requests with STOP-AFTER and keeps serving', async () => {
    const err = (await backend.request('session.ping', { sleep: 5 }, { timeoutSeconds: 1 }).catch((e) => e)) as BackendError;
    expect(err.code).toBe(ERR_TIMEOUT);
    const pong = await backend.request<{ pong: boolean }>('session.ping');
    expect(pong.pong).toBe(true);
  });

  it('disconnects and reconnects a database', async () => {
    const off = await backend.request<{ connected: boolean }>('session.disconnect', { name: 's2k' });
    expect(off.connected).toBe(false);
    const on = await backend.request<{ connected: boolean }>('session.connect', { name: 's2k', connect: '-db db/s2k -1' });
    expect(on.connected).toBe(true);
  });

  it('round-trips unicode text', async () => {
    const text = 'Zürich – 東京 ✓ "quoted" \ back';
    const big = 'x'.repeat(200_000);
    const res = await backend.request<{ text: string; big: string }>('session.echo', { text, big });
    expect(res.text).toBe(text);
    expect(res.big.length).toBe(200_000);
  });

  it('restarts after a crash', async () => {
    backend.kill();
    expect(backend.state).toBe('failed');
    const pong = await backend.request<{ pong: boolean }>('session.ping');
    expect(pong.pong).toBe(true);
    expect(backend.state).toBe('ready');
  });
});
