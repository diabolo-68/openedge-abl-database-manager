import { describe, expect, it, vi } from 'vitest';
import { SchemaCache } from '../../src/schema/schemaCache';
import { filterTables, needsFieldNames, parseTableFilter, wildcardToRegex } from '../../src/schema/tableFilter';
import type { TableInfo } from '../../src/schema/types';

const t = (name: string, extra: Partial<TableInfo> = {}): TableInfo => ({
  name,
  label: '',
  description: '',
  dumpName: name.toLowerCase(),
  hidden: false,
  frozen: false,
  number: 1,
  system: false,
  vst: false,
  ...extra,
});

const TABLES = [t('Customer'), t('Order'), t('OrderLine'), t('Item'), t('Secret', { hidden: true }), t('_File', { system: true, number: -1 })];
const names = (list: TableInfo[]) => list.map((x) => x.name);

describe('table filter', () => {
  it('matches part of the name, case-insensitive', () => {
    expect(names(filterTables(TABLES, 'ord'))).toEqual(['Order', 'OrderLine']);
    expect(names(filterTables(TABLES, 'CUST'))).toEqual(['Customer']);
  });

  it('supports comma separated lists', () => {
    expect(names(filterTables(TABLES, 'item, cust'))).toEqual(['Item', 'Customer']); // exact match first
  });

  it('supports wildcards anchored to the whole name', () => {
    expect(names(filterTables(TABLES, 'order*'))).toEqual(['Order', 'OrderLine']);
    expect(names(filterTables(TABLES, '*line'))).toEqual(['OrderLine']);
    expect(names(filterTables(TABLES, 'it?m'))).toEqual(['Item']);
    expect(names(filterTables(TABLES, 'rder*'))).toEqual([]);
  });

  it('puts exact matches first', () => {
    expect(names(filterTables([t('OrderLine'), t('Order')], 'order'))).toEqual(['Order', 'OrderLine']);
  });

  it('hides hidden and system tables unless asked', () => {
    expect(names(filterTables(TABLES, ''))).not.toContain('Secret');
    expect(names(filterTables(TABLES, '', { showHidden: true }))).toContain('Secret');
    expect(names(filterTables(TABLES, ''))).not.toContain('_File');
    expect(names(filterTables(TABLES, '', { showSystem: true }))).toContain('_File');
  });

  it('filters on field names with field: / f:', () => {
    const fieldsByTable = { Customer: ['CustNum', 'Name'], Order: ['OrderNum', 'CustNum'], Item: ['ItemNum'] };
    expect(names(filterTables(TABLES, 'field:custnum', { fieldsByTable }))).toEqual(['Customer', 'Order']);
    expect(names(filterTables(TABLES, 'f:item*', { fieldsByTable }))).toEqual(['Item']);
    expect(needsFieldNames('cust, f:x')).toBe(true);
    expect(needsFieldNames('cust')).toBe(false);
  });

  it('escapes regex characters', () => {
    expect(wildcardToRegex('a.b(c)', true).test('a.b(c)')).toBe(true);
    expect(wildcardToRegex('a.b', true).test('axb')).toBe(false);
    expect(parseTableFilter(' , ;')).toEqual([]);
  });
});

describe('schema cache', () => {
  function fakeRequester(signature = { v: 'sig1' }) {
    const request = vi.fn(async (method: string, params?: Record<string, unknown>) => {
      switch (method) {
        case 'schema.getSignature':
          return { signature: signature.v } as never;
        case 'schema.getTables':
          return (params?.includeSystem ? TABLES : TABLES.filter((x) => !x.system)) as never;
        case 'schema.getFields':
          return [{ name: 'F1' }] as never;
        case 'schema.getIndexes':
          return [{ name: 'I1' }] as never;
        default:
          throw new Error(method);
      }
    });
    return { request };
  }

  it('caches tables, fields and indexes', async () => {
    const r = fakeRequester();
    let now = 0;
    const c = new SchemaCache(r, 1000, () => now);
    await c.tables('s2k');
    await c.tables('S2K');
    await c.fields('s2k', 'Customer');
    await c.fields('s2k', 'customer');
    await c.indexes('s2k', 'Customer');
    const calls = r.request.mock.calls.map((x) => x[0]);
    expect(calls.filter((m) => m === 'schema.getTables')).toHaveLength(1);
    expect(calls.filter((m) => m === 'schema.getFields')).toHaveLength(1);
    expect(calls.filter((m) => m === 'schema.getSignature')).toHaveLength(1);
    now = 500;
    expect(await c.table('s2k', 'order')).toMatchObject({ name: 'Order' });
  });

  it('coalesces concurrent requests', async () => {
    const r = fakeRequester();
    const c = new SchemaCache(r);
    await Promise.all([c.tables('s2k'), c.tables('s2k'), c.tables('s2k')]);
    expect(r.request.mock.calls.filter((x) => x[0] === 'schema.getTables')).toHaveLength(1);
  });

  it('invalidates when the schema signature changes', async () => {
    const sig = { v: 'sig1' };
    const r = fakeRequester(sig);
    let now = 0;
    const c = new SchemaCache(r, 1000, () => now);
    await c.tables('s2k');
    await c.fields('s2k', 'Customer');
    now = 2000;
    expect(await c.revalidate('s2k')).toBe(false); // same signature
    sig.v = 'sig2';
    now = 4000;
    expect(await c.revalidate('s2k')).toBe(true);
    await c.tables('s2k');
    await c.fields('s2k', 'Customer');
    expect(r.request.mock.calls.filter((x) => x[0] === 'schema.getTables')).toHaveLength(2);
    expect(r.request.mock.calls.filter((x) => x[0] === 'schema.getFields')).toHaveLength(2);
  });

  it('can be cleared per database', async () => {
    const r = fakeRequester();
    const c = new SchemaCache(r);
    await c.tables('s2k');
    c.clear('s2k');
    await c.tables('s2k');
    expect(r.request.mock.calls.filter((x) => x[0] === 'schema.getTables')).toHaveLength(2);
  });
});
