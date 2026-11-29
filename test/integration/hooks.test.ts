import * as fs from 'node:fs';
import * as path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AblBackend } from '../../src/backend/backendClient';
import type { BackendError } from '../../src/backend/protocol';
import type { OpenQueryResult } from '../../src/query/types';
import { repoRoot } from '../support/oe';
import { dlc, startBackend, workPath } from './fixture';

const hooksFile = path.join(repoRoot, 'test', 'fixtures', 'workspace', 'hooks', 'myHooks.p');
const logFile = workPath('integration-hooks', 'session', 'tmp', 'ddhooks.log');

describe.skipIf(!dlc)('customisation hooks (phase 8)', () => {
  let b: AblBackend;
  const db = 's2k';
  beforeAll(async () => {
    fs.rmSync(logFile, { force: true });
    b = await startBackend('integration-hooks', { hooksProcedure: hooksFile });
  });
  afterAll(async () => b?.stop());

  const log = () => (fs.existsSync(logFile) ? fs.readFileSync(logFile, 'utf8') : '');

  it('loads the hooks procedure and runs StartDatabaseManager', async () => {
    const info = await b.request<{ loaded: boolean; hooks: string[]; error: string }>('hooks.info');
    expect(info.error).toBe('');
    expect(info.loaded).toBe(true);
    expect(info.hooks).toEqual(expect.arrayContaining(['CustomQuery', 'PreSave', 'PreDelete', 'GetFilterValue']));
    expect(log()).toMatch(/^start/m);
  });

  it('CustomQuery rewrites queries and QueryOpen sees the final query', async () => {
    const all = await b.request<OpenQueryResult>('query.open', { db, table: 'Customer', batchSize: 5000 });
    expect(all.query).toMatch(/CustNum < 3100/);
    expect(all.rows.every((r) => (r.v[0] as number) < 3100)).toBe(true);
    const some = await b.request<OpenQueryResult>('query.open', { db, table: 'Customer', where: 'Country = "USA"', batchSize: 5000 });
    expect(some.query).toMatch(/where Customer\.CustNum < 3100 and Country = "USA"/);
    expect(log()).toMatch(/query for each s2k\.Customer no-lock where Customer\.CustNum < 3100/);
    const items = await b.request<OpenQueryResult>('query.open', { db, table: 'Item', batchSize: 1 });
    expect(items.query).not.toMatch(/3100/);
  });

  it('CustomFormat changes the display format', async () => {
    const r = await b.request<OpenQueryResult>('query.open', { db, table: 'Customer', where: 'Balance > 1000', batchSize: 1 });
    const i = r.columns.findIndex((c) => c.key === 'Balance');
    expect(r.columns[i].format).toBe('>>>>>>9');
    expect(r.rows[0].d[i]).toMatch(/^\d+$/);
  });

  it('gives column hints (show / filter / format)', async () => {
    const hints = await b.request<Record<string, { show?: boolean; filter?: string; format?: string }>>('hooks.columnHints', {
      db,
      table: 'Customer',
      fields: ['CustNum', 'Comments', 'Country', 'Balance'],
    });
    expect(hints.Comments).toEqual({ show: false });
    expect(hints.Country).toEqual({ show: true, filter: 'USA' });
    expect(hints.Balance).toEqual({ show: true, format: '>>>>>>9' });
    await b.request('hooks.saveFilters', { db, table: 'Customer', filters: { Name: 'abc' } });
    expect(log()).toMatch(/filter Name=abc/);
  });

  it('PreSave can veto a change', async () => {
    const e = (await b.request('crud.save', { db, table: 'Customer', values: { CustNum: 99801, Name: 'forbidden' }, disableTriggers: true }).catch((x) => x)) as BackendError;
    expect(e.message).toMatch(/not allowed \(PreSave hook\)/);
    const ok = await b.request<{ rowid: string }>('crud.save', { db, table: 'Customer', values: { CustNum: 99801, Name: 'fine' }, disableTriggers: true });
    expect(ok.rowid).toMatch(/^0x/);
    await b.request('crud.delete', { db, table: 'Customer', rowids: [ok.rowid], disableTriggers: true });
  });

  it('PreDelete can veto a delete', async () => {
    const r = await b.request<OpenQueryResult>('query.open', { db, table: 'Customer', where: 'CustNum = 3000', batchSize: 1 });
    const e = (await b.request('crud.delete', { db, table: 'Customer', rowids: [r.rows[0].r], disableTriggers: true }).catch((x) => x)) as BackendError;
    expect(e.message).toMatch(/protected \(PreDelete hook\)/);
  });

  it('CustomDump is called after a dump', async () => {
    const file = workPath('integration-hooks', 'state.d');
    await b.request('dump.dumpData', { db, table: 'State', file });
    expect(log()).toContain(`dump ${file}`);
  });

  it('a broken hooks procedure does not break the backend', async () => {
    const b2 = await startBackend('integration-hooks-broken', { hooksProcedure: path.join(repoRoot, 'test', 'fixtures', 'does-not-exist.p') });
    try {
      const info = await b2.request<{ loaded: boolean; error: string }>('hooks.info');
      expect(info.loaded).toBe(false);
      expect(info.error).toMatch(/does-not-exist|not/);
      const r = await b2.request<OpenQueryResult>('query.open', { db, table: 'Customer', batchSize: 1 });
      expect(r.rows).toHaveLength(1);
    } finally {
      await b2.stop();
    }
  });
});
