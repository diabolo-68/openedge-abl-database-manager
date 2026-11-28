import { tableType } from '../../src/schema/tableFilter';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AblBackend } from '../../src/backend/backendClient';
import { BackendError } from '../../src/backend/protocol';
import type { FieldInfo, IndexInfo, TableInfo } from '../../src/schema/types';
import { dlc, startBackend } from './fixture';

describe.skipIf(!dlc)('schema library (phase 2)', () => {
  let b: AblBackend;
  beforeAll(async () => {
    b = await startBackend('integration-schema');
  });
  afterAll(async () => b?.stop());

  it('lists the user tables of sports2020', async () => {
    const tables = await b.request<TableInfo[]>('schema.getTables', { db: 's2k' });
    const names = tables.map((t) => t.name);
    expect(names).toContain('Customer');
    expect(names).toContain('Order');
    expect(names.every((n) => !n.startsWith('_'))).toBe(true);
    expect(names).toEqual([...names].sort((a, b) => a.localeCompare(b, 'en', { sensitivity: 'base' })));
    const cust = tables.find((t) => t.name === 'Customer')!;
    expect(cust.system).toBe(false);
    expect(typeof cust.description).toBe('string');
  });

  it('includes metaschema and VST tables on request', async () => {
    const tables = await b.request<TableInfo[]>('schema.getTables', { db: 's2k', includeSystem: true });
    expect(tables.find((t) => t.name === '_File')?.system).toBe(true);
    expect(tables.find((t) => t.name === '_Connect')?.vst).toBe(true);
  });

  it('lists the SQL catalog with its owner and reads its schema (not its data)', async () => {
    const tables = await b.request<TableInfo[]>('schema.getTables', { db: 's2k', includeSystem: true });
    const sys = tables.find((t) => t.name === 'SYSTABLES');
    expect(sys).toMatchObject({ owner: 'SYSPROGRESS', system: true });
    expect(tableType(sys!)).toBe('sql');
    expect(tableType(tables.find((t) => t.name === 'Customer')!)).toBe('user');
    expect(tables.find((t) => t.name === 'Customer')?.owner).toBe('PUB');
    const fields = await b.request<FieldInfo[]>('schema.getFields', { db: 's2k', table: 'SYSTABLES' });
    expect(fields.map((f) => f.name.toUpperCase())).toContain('TBL');
  });

  it('returns the fields in order with their attributes', async () => {
    const fields = await b.request<FieldInfo[]>('schema.getFields', { db: 's2k', table: 'Customer' });
    expect(fields[0].name).toBe('CustNum');
    const custNum = fields[0];
    expect(custNum.type).toBe('integer');
    expect(custNum.format).toBeTruthy();
    const orders = fields.map((f) => f.order);
    expect(orders).toEqual([...orders].sort((a, b) => a - b));
    const salesRep = await b.request<FieldInfo[]>('schema.getFields', { db: 's2k', table: 'Salesrep' });
    const monthQuota = salesRep.find((f) => f.name === 'MonthQuota')!;
    expect(monthQuota.extent).toBe(12);
  });

  it('returns the indexes with primary / unique flags and fields', async () => {
    const idx = await b.request<IndexInfo[]>('schema.getIndexes', { db: 's2k', table: 'Customer' });
    const primary = idx.filter((i) => i.primary);
    expect(primary).toHaveLength(1);
    expect(primary[0].name).toBe('CustNum');
    expect(primary[0].unique).toBe(true);
    expect(primary[0].fields.map((f) => f.name)).toEqual(['CustNum']);
    const comments = idx.find((i) => i.word);
    expect(comments?.fields[0].name).toBe('Comments');
    expect(idx.every((i) => i.active)).toBe(true);
  });

  it('returns field names per table', async () => {
    const all = await b.request<Record<string, string[]>>('schema.getAllFieldNames', { db: 's2k' });
    expect(all.Customer).toContain('CustNum');
    expect(all.Order).toContain('OrderDate');
  });

  it('returns a stable schema signature', async () => {
    const a = await b.request<{ signature: string }>('schema.getSignature', { db: 's2k' });
    const c = await b.request<{ signature: string }>('schema.getSignature', { db: 's2k' });
    expect(a.signature).toMatch(/^\d+-\d+-\d+$/);
    expect(a.signature).toBe(c.signature);
  });

  it('reports unknown tables and databases', async () => {
    const e1 = (await b.request('schema.getFields', { db: 's2k', table: 'Nope' }).catch((e) => e)) as BackendError;
    expect(e1.message).toMatch(/Table 'Nope' not found/);
    const e2 = (await b.request('schema.getTables', { db: 'xyz' }).catch((e) => e)) as BackendError;
    expect(e2.message).toMatch(/not connected/);
  });
});
