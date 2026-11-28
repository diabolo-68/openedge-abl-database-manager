import * as fs from 'node:fs';
import * as net from 'node:net';
import * as path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { AblBackend } from '../../src/backend/backendClient';
import { MemoryLogger } from '../../src/util/logger';
import { createTestDb, repoRoot } from '../support/oe';
import { dlc, workPath } from './fixture';

describe.skipIf(!dlc)('backend handshake', () => {
  let backend: AblBackend | undefined;
  const squatters: net.Socket[] = [];

  afterAll(async () => {
    for (const s of squatters) s.destroy();
    await backend?.stop();
  });

  it('starts although another local process connects first and sends nothing', async () => {
    const work = workPath('integration-handshake');
    const session = path.join(work, 'session');
    createTestDb(dlc!, path.join(work, 'db'), 's2k');
    fs.rmSync(session, { recursive: true, force: true });
    backend = new AblBackend({
      dlc: dlc!,
      cwd: work,
      ablDir: path.join(repoRoot, 'abl'),
      workDir: session,
      propath: [],
      databases: [{ name: 's2k', connect: '-db db/s2k -1' }],
      timeoutSeconds: 20,
      startupTimeoutMs: 20_000,
      logger: new MemoryLogger(),
    });
    // as soon as the parameter file shows the port, a squatter connects (before _progres does)
    let squatted = false;
    const watch = setInterval(() => {
      if (squatted || !fs.existsSync(session)) return;
      const f = fs.readdirSync(session).find((n) => /^start-.*\.json$/.test(n));
      if (!f) return;
      try {
        const { port } = JSON.parse(fs.readFileSync(path.join(session, f), 'utf8')) as { port: number };
        squatters.push(net.connect(port, '127.0.0.1'));
        squatted = true;
      } catch {
        /* file being written or already deleted by the backend */
      }
    }, 2);
    try {
      const hello = await backend.start();
      expect(squatted, 'the squatter connected first').toBe(true);
      expect(hello.databases[0]).toMatchObject({ name: 's2k', connected: true });
      expect(await backend.request<{ pong: boolean }>('session.ping')).toBeTruthy();
    } finally {
      clearInterval(watch);
    }
  });
});
