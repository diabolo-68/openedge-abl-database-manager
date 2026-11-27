import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AblBackend } from '../../src/backend/backendClient';
import type { BackendError } from '../../src/backend/protocol';
import type { NextResult, OpenQueryResult } from '../../src/query/types';
import { dlc, startBackend } from './fixture';

interface Sequence {
  name: string;
  current: number | null;
  increment: number;
  initial: number;
}

describe.skipIf(!dlc)('robustness & multi-environment (phase 9)', () => {
  let b: AblBackend;
  const db = 's2k';
  beforeAll(async () => {
    b = await startBackend('integration-robust');
  });
  afterAll(async () => b?.stop());

  it('lists sequences with their current values', async () => {
    const seqs = await b.request<Sequence[]>('schema.getSequences', { db });
    expect(seqs.map((s) => s.name)).toContain('NextCustNum');
    const s = seqs.find((x) => x.name === 'NextCustNum')!;
    expect(typeof s.current).toBe('number');
    expect(s.increment).toBeGreaterThan(0);
  });

  it('sets a sequence value', async () => {
    const before = (await b.request<Sequence[]>('schema.getSequences', { db })).find((x) => x.name === 'NextOrdNum')!.current!;
    const r = await b.request<{ current: number }>('schema.setSequence', { db, name: 'NextOrdNum', value: before + 1000 });
    expect(r.current).toBe(before + 1000);
    await b.request('schema.setSequence', { db, name: 'NextOrdNum', value: before });
  });

  it('reports multi-tenancy (sports2020 is not multi-tenant)', async () => {
    const t = await b.request<{ multiTenant: boolean; tenants: unknown[] }>('session.tenants', { db });
    expect(t).toMatchObject({ multiTenant: false, tenants: [] });
    const e = (await b.request('session.setTenant', { db, tenant: 'x' }).catch((x) => x)) as BackendError;
    expect(e.message).toMatch(/not multi-tenant/);
  });

  it('does not send LOB content with the rows, loads it on demand', async () => {
    const r = await b.request<OpenQueryResult>('query.open', { db, table: 'Item', batchSize: 5 });
    const i = r.columns.findIndex((c) => c.key === 'ItemImage');
    expect(r.columns[i].type).toBe('blob');
    expect(r.rows.every((row) => row.v[i] === null && row.d[i] === '<BLOB>')).toBe(true);
    const lob = await b.request<{ type: string; size: number; hex?: string }>('query.getLob', { db, table: 'Item', rowid: r.rows[0].r, field: 'ItemImage' });
    expect(lob.type).toBe('blob');
    expect(lob.size).toBeGreaterThanOrEqual(0);
    if (lob.size > 0) expect(lob.hex!.length).toBe(Math.min(lob.size, 4096) * 2);
  });

  it('reads CLOB text with truncation', async () => {
    const r = await b.request<OpenQueryResult>('query.open', { db, table: '_Sysautostats', batchSize: 1 });
    if (!r.rows.length) return; // no autostats in this database
    const lob = await b.request<{ type: string; truncated: boolean }>('query.getLob', { db, table: '_Sysautostats', rowid: r.rows[0].r, field: '_Misc', maxChars: 5 });
    expect(lob.type).toBe('clob');
  });

  it('pages through a large result without keeping it in memory', async () => {
    const r = await b.request<OpenQueryResult>('query.open', { db, table: 'OrderLine', batchSize: 2000 });
    let total = r.rows.length;
    let done = r.done;
    const started = Date.now();
    while (!done) {
      const n = await b.request<NextResult>('query.next', { queryId: r.queryId, batchSize: 2000 });
      total += n.rows.length;
      done = n.done;
    }
    const counted = (await b.request<{ count: number }>('query.count', { db, table: 'OrderLine' })).count;
    expect(total).toBe(counted);
    expect(total).toBeGreaterThan(10000);
    expect(Date.now() - started).toBeLessThan(30000);
  });

  it('keeps working after many failing requests', async () => {
    for (let i = 0; i < 20; i++) await b.request('query.open', { db, table: 'Customer', where: `nope${i} = 1` }).catch(() => undefined);
    const ok = await b.request<OpenQueryResult>('query.open', { db, table: 'Customer', batchSize: 1 });
    expect(ok.rows).toHaveLength(1);
  });
});
