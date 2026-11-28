import * as fs from 'node:fs';
import * as path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { parseDbanalysRecordSummary } from '../../src/dbadmin/dbanalys';
import { holderState, serverDatabase, startArgs, stopArgs } from '../../src/dbadmin/dbServer';
import { runOpenEdgeTool, startDetached } from '../../src/dbadmin/openedgeProcess';
import { createTestDb } from '../support/oe';
import { dlc, workPath } from './fixture';

describe.skipIf(!dlc)('starting and stopping a database server', () => {
  const work = workPath('integration-dbserver');
  const port = String(23000 + Math.floor(Math.random() * 5000));
  let started = false;

  afterAll(async () => {
    // also after a failed or interrupted start: a broker left running would lock the database files
    if (started || fs.existsSync(path.join(work, 'srv.lk'))) await runOpenEdgeTool(dlc!, '_mprshut', [path.join(work, 'srv'), '-by'], { timeoutMs: 60_000 }).catch(() => undefined);
  });

  const holder = async (db: string) => holderState((await runOpenEdgeTool(dlc!, '_proutil', [db, '-C', 'holder'], { timeoutMs: 20_000 })).code);

  it('starts the broker with _mprosrv and stops it with _mprshut -by, as proutil -C holder reports', async () => {
    createTestDb(dlc!, work, 'srv');
    const server = serverDatabase({ platform: process.platform, name: 'srv', connect: `-db srv -H localhost -S ${port}`, rootDir: work, exists: (f) => fs.existsSync(f) });
    expect(server.dbPath).toBe(path.join(work, 'srv'));
    expect(await holder(server.dbPath)).toBe('stopped');

    // the broker keeps running (on Windows _mprosrv is the broker): started once proutil -C holder says so
    const broker = startDetached(dlc!, '_mprosrv', startArgs(server), work);
    started = true;
    let exited: number | null | undefined;
    void broker.exit.then((c) => (exited = c));
    for (let i = 0; i < 120 && (await holder(server.dbPath)) !== 'running'; i++) {
      expect(exited ?? 0, 'the broker ended with an error').toBe(0);
      await new Promise((r) => setTimeout(r, 500));
    }
    expect(await holder(server.dbPath)).toBe('running');

    const stop = await runOpenEdgeTool(dlc!, '_mprshut', stopArgs(server), { cwd: work, timeoutMs: 120_000 });
    expect(stop.code, stop.stdout + stop.stderr).toBe(0);
    for (let i = 0; i < 60 && (await holder(server.dbPath)) !== 'stopped'; i++) await new Promise((r) => setTimeout(r, 500));
    expect(await holder(server.dbPath)).toBe('stopped');
    started = false;
  }, 240_000);

  it('analyzes the database with proutil -C dbanalys and reads its record summary', async () => {
    const db = path.join(work, 'srv');
    const r = await runOpenEdgeTool(dlc!, '_proutil', [db, '-C', 'dbanalys'], { cwd: work, timeoutMs: 600_000 });
    expect(r.code, r.stderr).toBe(0);
    const rows = parseDbanalysRecordSummary(r.stdout + r.stderr);
    expect(rows.find((x) => x.table === 'Customer')).toMatchObject({ area: 'Data Area', records: 1117 });
    expect(rows.length).toBeGreaterThan(50);
  }, 600_000);

  it('reports a utility that does not exist', async () => {
    await expect(runOpenEdgeTool(dlc!, 'no-such-tool', [])).rejects.toThrow(/not found/);
  });
});
