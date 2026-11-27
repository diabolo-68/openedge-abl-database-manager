import * as fs from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AblBackend } from '../../src/backend/backendClient';
import type { BackendError } from '../../src/backend/protocol';
import type { OpenQueryResult } from '../../src/query/types';
import { dlc, startBackend, workPath } from './fixture';

interface LoadResult {
  loaded: number;
  errors: { line: number; message: string }[];
  dryRun: boolean;
}

describe.skipIf(!dlc)('dump / load library (phase 5)', () => {
  let b: AblBackend;
  const db = 's2k';
  const out = (f: string) => workPath('integration-dump', f);
  beforeAll(async () => {
    b = await startBackend('integration-dump');
  });
  afterAll(async () => b?.stop());

  const count = async (table: string, where = '') => (await b.request<{ count: number }>('query.count', { db, table, where })).count;

  it('dumps a table in .d (EXPORT) format', async () => {
    const r = await b.request<{ records: number }>('dump.dumpData', { db, table: 'State', file: out('state.d') });
    expect(r.records).toBe(await count('State'));
    const lines = fs.readFileSync(out('state.d'), 'utf8').trim().split(/\r?\n/);
    expect(lines).toHaveLength(r.records);
    expect(lines[0]).toMatch(/^"[A-Z]{2}" "/);
  });

  it('dumps with a WHERE clause and selected rowids', async () => {
    const r = await b.request<{ records: number }>('dump.dumpData', { db, table: 'Customer', where: 'Customer.Country = "USA" and CustNum < 3100', file: out('cust.d') });
    expect(r.records).toBe(await count('Customer', 'Country = "USA" and CustNum < 3100'));
    const q = await b.request<OpenQueryResult>('query.open', { db, table: 'Customer', batchSize: 3 });
    const sel = await b.request<{ records: number }>('dump.dumpData', { db, table: 'Customer', rowids: q.rows.map((x) => x.r), file: out('sel.d') });
    expect(sel.records).toBe(3);
  });

  it('rejects invalid queries and table names', async () => {
    const e = (await b.request('dump.dumpData', { db, table: 'Customer', where: 'nope = 1', file: out('x.d') }).catch((x) => x)) as BackendError;
    expect(e.message).toMatch(/Invalid query/);
    const e2 = (await b.request('dump.dumpData', { db, table: 'Customer no-lock: quit. for each Item', file: out('x.d') }).catch((x) => x)) as BackendError;
    expect(e2.message).toMatch(/Invalid table name/);
  });

  it('enforces schema delete validation (static DELETE fallback)', async () => {
    const q = await b.request<OpenQueryResult>('query.open', { db, table: 'State', batchSize: 1 });
    const e = (await b.request('crud.delete', { db, table: 'State', rowids: [q.rows[0].r], disableTriggers: true }).catch((x) => x)) as BackendError;
    expect(e.message).toMatch(/used by at least one Customer/);
    expect(await count('State')).toBeGreaterThan(0);
  });

  it('loads a .d file (dry run first, then for real)', async () => {
    // dump the departments, delete them, check and load them back
    const n = await count('Department');
    expect(n).toBeGreaterThan(0);
    await b.request('dump.dumpData', { db, table: 'Department', file: out('dept.d') });
    const q = await b.request<OpenQueryResult>('query.open', { db, table: 'Department', batchSize: 1000 });
    await b.request('crud.delete', { db, table: 'Department', rowids: q.rows.map((x) => x.r), disableTriggers: true });
    expect(await count('Department')).toBe(0);
    const dry = await b.request<LoadResult>('dump.loadData', { db, table: 'Department', file: out('dept.d'), dryRun: true, disableTriggers: true });
    expect(dry).toMatchObject({ loaded: n, errors: [], dryRun: true });
    expect(await count('Department')).toBe(0);
    const real = await b.request<LoadResult>('dump.loadData', { db, table: 'Department', file: out('dept.d'), disableTriggers: true });
    expect(real.loaded).toBe(n);
    expect(await count('Department')).toBe(n);
  });

  it('reports the failing lines of a load', async () => {
    // loading the same file again violates the unique index on every line
    const r = await b.request<LoadResult>('dump.loadData', { db, table: 'Department', file: out('dept.d'), disableTriggers: true, stopAfterErrors: 3 });
    expect(r.loaded).toBe(0);
    expect(r.errors.length).toBeGreaterThanOrEqual(3);
    expect(r.errors[0].line).toBe(1);
  });

  it('dumps .df definitions', async () => {
    await b.request('dump.dumpDf', { db, tables: 'Customer,Order', file: out('two.df') });
    const df = fs.readFileSync(out('two.df'), 'utf8');
    expect(df).toMatch(/ADD TABLE "Customer"/);
    expect(df).toMatch(/ADD TABLE "Order"/);
    expect(df).not.toMatch(/ADD TABLE "Item"/);
    await b.request('dump.dumpDf', { db, tables: 'ALL', file: out('all.df') });
    expect(fs.readFileSync(out('all.df'), 'utf8')).toMatch(/ADD TABLE "Item"/);
  });

  it('saves many records with per-record errors and dry runs', async () => {
    const before = await count('Customer');
    const records = [{ values: { CustNum: 99501, Name: 'A' } }, { values: { CustNum: 99501, Name: 'dup' } }, { values: { CustNum: 99502, Name: 'B', CreditLimit: 'x' } }, { values: { CustNum: 99503, Name: 'C' } }];
    const dry = await b.request<{ created: number; errors: { index: number }[] }>('dump.saveMany', { db, table: 'Customer', records, dryRun: true, disableTriggers: true });
    expect(dry.created).toBe(2);
    expect(dry.errors.map((e) => e.index)).toEqual([2, 3]);
    expect(await count('Customer')).toBe(before);
    const real = await b.request<{ created: number; rowids: string[] }>('dump.saveMany', { db, table: 'Customer', records, disableTriggers: true });
    expect(real.created).toBe(2);
    expect(real.rowids).toHaveLength(2);
    expect(await count('Customer')).toBe(before + 2);
  });
});
