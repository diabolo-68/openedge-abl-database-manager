import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AblBackend } from '../../src/backend/backendClient';
import type { BackendError } from '../../src/backend/protocol';
import type { OpenQueryResult, QueryRow, RecordValues } from '../../src/query/types';
import { dlc, startBackend } from './fixture';

interface SaveResult extends RecordValues {
  dryRun: boolean;
}

describe.skipIf(!dlc)('crud library (phase 4)', () => {
  let b: AblBackend;
  const db = 's2k';
  beforeAll(async () => {
    b = await startBackend('integration-crud');
  });
  afterAll(async () => b?.stop());

  const count = async (table: string, where = '') => (await b.request<{ count: number }>('query.count', { db, table, where })).count;
  const record = (table: string, rowid: string) => b.request<RecordValues>('query.getRecord', { db, table, rowid });
  const save = (params: Record<string, unknown>) => b.request<SaveResult>('crud.save', { db, disableTriggers: true, ...params });

  it('returns the initial values of a new record without creating it', async () => {
    const before = await count('Customer');
    const d = await b.request<{ values: Record<string, unknown> }>('crud.defaults', { db, table: 'Customer' });
    expect(d.values).toHaveProperty('CustNum');
    expect(d.values.Country).toBe('USA');
    expect(await count('Customer')).toBe(before);
  });

  let rowid = '';

  it('creates a record', async () => {
    const r = await save({ table: 'Customer', values: { CustNum: 99001, Name: 'ABL Database Manager Test', Country: 'Switzerland', City: 'Zürich' } });
    expect(r.rowid).toMatch(/^0x/);
    rowid = r.rowid;
    expect(r.values.Name).toBe('ABL Database Manager Test');
    expect(await count('Customer', 'CustNum = 99001')).toBe(1);
  });

  it('updates a record with optimistic locking', async () => {
    const r = await save({ table: 'Customer', rowid, values: { Name: 'Renamed' }, original: { Name: 'ABL Database Manager Test' } });
    expect(r.values.Name).toBe('Renamed');
    expect((await record('Customer', rowid)).values.City).toBe('Zürich');
  });

  it('refuses to overwrite a record changed since it was read', async () => {
    const e = (await save({ table: 'Customer', rowid, values: { Name: 'Mine' }, original: { Name: 'ABL Database Manager Test' } }).catch((x) => x)) as BackendError;
    expect(e.message).toMatch(/changed by another user.*Name/);
    expect((await record('Customer', rowid)).values.Name).toBe('Renamed');
  });

  it('converts numbers, decimals, logicals, dates and unknown values', async () => {
    const r = await save({ table: 'Customer', rowid, values: { CreditLimit: 1234.5, Balance: '99.25', Comments: null } });
    expect(r.values.CreditLimit).toBe(1234.5);
    expect(r.values.Balance).toBe(99.25);
    expect(r.values.Comments).toBeNull();
    const ord = await b.request<OpenQueryResult>('query.open', { db, table: 'Order', where: 'OrderNum = 10000', batchSize: 1 });
    const o = await save({ table: 'Order', rowid: ord.rows[0].r, values: { PromiseDate: '2024-05-06' } });
    expect(o.values.PromiseDate).toBe('2024-05-06');
    const o2 = await save({ table: 'Order', rowid: ord.rows[0].r, values: { PromiseDate: null } });
    expect(o2.values.PromiseDate).toBeNull();
  });

  it('updates a single extent element and whole extents', async () => {
    const rep = await b.request<OpenQueryResult>('query.open', { db, table: 'Salesrep', batchSize: 1 });
    const id = rep.rows[0].r;
    const r = await save({ table: 'Salesrep', rowid: id, values: { 'MonthQuota[2]': 4242 } });
    expect((r.values.MonthQuota as number[])[1]).toBe(4242);
    const all = Array.from({ length: 12 }, (_, i) => i + 1);
    const r2 = await save({ table: 'Salesrep', rowid: id, values: { MonthQuota: all } });
    expect(r2.values.MonthQuota).toEqual(all);
  });

  it('reports conversion errors with the field name', async () => {
    const e = (await save({ table: 'Customer', rowid, values: { CreditLimit: 'abc' } }).catch((x) => x)) as BackendError;
    expect(e.message).toMatch(/CreditLimit/);
  });

  it('does not keep anything on a dry run', async () => {
    const before = await count('Customer');
    const r = await save({ table: 'Customer', values: { CustNum: 99002, Name: 'Dry' }, dryRun: true });
    expect(r.dryRun).toBe(true);
    expect(await count('Customer')).toBe(before);
  });

  it('rolls back on a unique index violation', async () => {
    const e = (await save({ table: 'Customer', values: { CustNum: 99001, Name: 'Duplicate' } }).catch((x) => x)) as BackendError;
    expect(e.message.length).toBeGreaterThan(0);
    expect(await count('Customer', 'CustNum = 99001')).toBe(1);
  });

  it('refuses to change system tables', async () => {
    const e = (await save({ table: '_File', values: { '_File-Name': 'x' } }).catch((x) => x)) as BackendError;
    expect(e.message).toMatch(/System tables/);
  });

  it('refreshes grid rows by rowid', async () => {
    const r = await b.request<{ rows: QueryRow[]; missing: string[] }>('query.getRows', { db, table: 'Customer', rowids: [rowid, '0x0000000000ffffff'] });
    expect(r.rows).toHaveLength(1);
    expect(r.rows[0].r).toBe(rowid);
    expect(r.missing).toEqual(['0x0000000000ffffff']);
  });

  it('deletes records in one transaction', async () => {
    const r2 = await save({ table: 'Customer', values: { CustNum: 99003, Name: 'Second' } });
    const d = await b.request<{ deleted: number }>('crud.delete', { db, table: 'Customer', rowids: [rowid, r2.rowid], disableTriggers: true });
    expect(d.deleted).toBe(2);
    expect(await count('Customer', 'CustNum >= 99000')).toBe(0);
    const e = (await record('Customer', rowid).catch((x) => x)) as BackendError;
    expect(e.message).toMatch(/not found/);
  });
});
