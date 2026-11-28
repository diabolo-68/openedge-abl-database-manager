import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AblBackend } from '../../src/backend/backendClient';
import { BackendError } from '../../src/backend/protocol';
import { combineWhere, splitUserQuery } from '../../src/query/queryBuilder';
import type { NextResult, OpenQueryResult, RecordValues } from '../../src/query/types';
import { dlc, startBackend } from './fixture';

describe.skipIf(!dlc)('query library (phase 3)', () => {
  let b: AblBackend;
  beforeAll(async () => {
    b = await startBackend('integration-query');
  });
  afterAll(async () => b?.stop());

  it('opens a query, returns columns and the first batch', async () => {
    const r = await b.request<OpenQueryResult>('query.open', { db: 's2k', table: 'Customer', batchSize: 10 });
    expect(r.queryId).toBeGreaterThan(0);
    expect(r.columns[0]).toMatchObject({ key: 'CustNum', field: 'CustNum', index: 0, type: 'integer' });
    expect(r.rows).toHaveLength(10);
    expect(r.done).toBe(false);
    expect(r.rows[0].r).toMatch(/^0x/);
    expect(typeof r.rows[0].v[0]).toBe('number');
    expect(r.rows[0].d).toHaveLength(r.columns.length);
  });

  it('pages through all records with next', async () => {
    const r = await b.request<OpenQueryResult>('query.open', { db: 's2k', table: 'Customer', batchSize: 400 });
    let total = r.rows.length;
    let done = r.done;
    while (!done) {
      const n = await b.request<NextResult>('query.next', { queryId: r.queryId, batchSize: 400 });
      total += n.rows.length;
      done = n.done;
    }
    expect(total).toBe(1117);
    const closed = (await b.request('query.next', { queryId: r.queryId }).catch((e) => e)) as BackendError;
    expect(closed.message).toMatch(/closed/);
  });

  it('applies where, sort and column filters', async () => {
    const where = combineWhere('country = "USA"', [{ field: 'Name', type: 'character', value: 'a' }]);
    const r = await b.request<OpenQueryResult>('query.open', {
      db: 's2k',
      table: 'Customer',
      where,
      sort: [{ field: 'Name', desc: true }],
      batchSize: 1000,
    });
    const nameIdx = r.columns.findIndex((c) => c.key === 'Name');
    const names = r.rows.map((x) => x.v[nameIdx] as string);
    expect(names.length).toBeGreaterThan(0);
    expect(names.every((n) => n.toLowerCase().startsWith('a'))).toBe(true);
    expect(r.query).toMatch(/by Customer\.Name descending/);
  });

  it('accepts USE-INDEX and BY typed in the query editor', async () => {
    const p = splitUserQuery('custnum < 3100 use-index Name by custnum descending');
    const r = await b.request<OpenQueryResult>('query.open', { db: 's2k', table: 'Customer', ...p, batchSize: 100 });
    const nums = r.rows.map((x) => x.v[0] as number);
    expect(nums.length).toBeGreaterThan(2);
    expect(nums.every((n) => n < 3100)).toBe(true);
    expect(nums).toEqual([...nums].sort((a, b) => b - a));
  });

  it('expands extent fields into one column per element', async () => {
    const r = await b.request<OpenQueryResult>('query.open', { db: 's2k', table: 'Salesrep', batchSize: 1 });
    const keys = r.columns.map((c) => c.key);
    expect(keys).toContain('MonthQuota[1]');
    expect(keys).toContain('MonthQuota[12]');
    expect(r.columns.find((c) => c.key === 'MonthQuota[3]')?.index).toBe(3);
  });

  it('returns dates as ISO strings and applies format overrides', async () => {
    const r = await b.request<OpenQueryResult>('query.open', {
      db: 's2k',
      table: 'Order',
      where: 'OrderNum = 10000',
      formats: { OrderDate: '99.99.9999', OrderNum: '>>>>>>9' },
      batchSize: 1,
    });
    const i = r.columns.findIndex((c) => c.key === 'OrderDate');
    expect(r.rows[0].v[i]).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(r.rows[0].d[i]).toMatch(/^\d{2}\.\d{2}\.\d{4}$/);
  });

  it('reports invalid queries without breaking the session', async () => {
    const e = (await b.request('query.open', { db: 's2k', table: 'Customer', where: 'nosuchfield = 1' }).catch((x) => x)) as BackendError;
    expect(e.message).toMatch(/Invalid query/);
    const ok = await b.request<OpenQueryResult>('query.open', { db: 's2k', table: 'Customer', batchSize: 1 });
    expect(ok.rows).toHaveLength(1);
  });

  it('counts records', async () => {
    const all = await b.request<{ count: number }>('query.count', { db: 's2k', table: 'Customer' });
    expect(all.count).toBe(1117);
    const open = await b.request<OpenQueryResult>('query.open', { db: 's2k', table: 'Customer', where: 'custnum < 3100', batchSize: 5000 });
    const some = await b.request<{ count: number }>('query.count', { db: 's2k', table: 'Customer', where: 'custnum < 3100', sort: [{ field: 'Name' }] });
    expect(some.count).toBe(open.rows.length);
  });

  it('reads a full record by rowid', async () => {
    const r = await b.request<OpenQueryResult>('query.open', { db: 's2k', table: 'Salesrep', batchSize: 1 });
    const rec = await b.request<RecordValues>('query.getRecord', { db: 's2k', table: 'Salesrep', rowid: r.rows[0].r });
    expect(rec.rowid).toBe(r.rows[0].r);
    expect(Array.isArray(rec.values.MonthQuota)).toBe(true);
    expect((rec.values.MonthQuota as unknown[]).length).toBe(12);
    expect(typeof rec.values.SalesRep).toBe('string');
  });

  it('reads many full records in one request and reports the missing ones', async () => {
    const r = await b.request<OpenQueryResult>('query.open', { db: 's2k', table: 'Salesrep', batchSize: 3 });
    const rowids = r.rows.map((x) => x.r);
    const res = await b.request<{ records: RecordValues[]; missing: string[] }>('query.getRecords', { db: 's2k', table: 'Salesrep', rowids: [...rowids, '0x00000000deadbeef'] });
    expect(res.records.map((x) => x.rowid)).toEqual(rowids);
    expect((res.records[0].values.MonthQuota as unknown[]).length).toBe(12);
    expect(res.missing).toEqual(['0x00000000deadbeef']);
  });

  it('limits the number of open cursors', async () => {
    for (let i = 0; i < 40; i++) await b.request('query.open', { db: 's2k', table: 'Customer', batchSize: 1 });
    const { count } = await b.request<{ count: number }>('query.openQueries');
    expect(count).toBeLessThanOrEqual(25);
  });

  it('round-trips non-ASCII data', async () => {
    const r = await b.request<OpenQueryResult>('query.open', { db: 's2k', table: 'Customer', where: 'Name matches "*ü*"', batchSize: 5 });
    const i = r.columns.findIndex((c) => c.key === 'Name');
    for (const row of r.rows) expect(String(row.v[i])).toContain('ü');
  });
});
