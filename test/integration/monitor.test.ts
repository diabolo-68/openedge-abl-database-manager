import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AblBackend } from '../../src/backend/backendClient';
import type { MonitorSample } from '../../src/monitor/types';
import { dlc, startBackend } from './fixture';

describe.skipIf(!dlc)('database monitor library (VSTs)', () => {
  let b: AblBackend;
  const db = 's2k';
  beforeAll(async () => {
    b = await startBackend('integration-monitor');
  });
  afterAll(async () => b?.stop());

  const sample = (sections?: string) => b.request<MonitorSample>('monitor.sample', { db, sections });

  it('returns cumulative activity counters', async () => {
    const s = await sample();
    expect(s.db).toBe('s2k');
    expect(Date.parse(s.time)).toBeGreaterThan(0);
    for (const k of ['commits', 'recReads', 'recUpdates', 'dbReads', 'dbWrites', 'logicalReads', 'osReads', 'upTime']) {
      expect(typeof s.counters[k], k).toBe('number');
    }
  });

  it('counts the activity between two samples', async () => {
    const a = await sample();
    await b.request('query.count', { db, table: 'OrderLine' });
    const c = await sample();
    expect(c.counters.recReads).toBeGreaterThan(a.counters.recReads);
    expect(c.counters.logicalReads).toBeGreaterThan(a.counters.logicalReads);
  });

  it('reports the database status, users and storage areas', async () => {
    const s = await sample('users,areas,transactions');
    expect(s.status.blockSize).toBeGreaterThan(0);
    expect(s.status.totalBuffers).toBeGreaterThan(0);
    expect(s.status.users).toBeGreaterThanOrEqual(1);
    expect(s.users!.length).toBeGreaterThanOrEqual(1);
    expect(s.users![0]).toHaveProperty('usr');
    expect(Array.isArray(s.transactions)).toBe(true);
    const schemaArea = s.areas!.find((a) => a.name === 'Schema Area');
    expect(schemaArea?.totalBlocks).toBeGreaterThan(0);
    // sports2020 areas end with a variable extent: they grow
    expect(schemaArea?.variable).toBe(true);
  });

  it('lists the startup parameters and the lock table size', async () => {
    const s = await sample('params');
    expect(s.params!.some((p) => p.name === '-B')).toBe(true);
    expect(s.status.lockTableSize).toBeGreaterThan(0);
  });

  it('reports the record activity per table since the database started (_TableStat)', async () => {
    const a = await sample('tables');
    const before = a.tables!.find((t) => t.name === 'Customer')?.reads ?? 0;
    await b.request('query.count', { db, table: 'Customer' });
    const c = await sample('tables');
    const customer = c.tables!.find((t) => t.name === 'Customer')!;
    expect(customer.num).toBeGreaterThan(0);
    expect(customer.reads).toBeGreaterThan(before);
    for (const k of ['creates', 'updates', 'deletes'] as const) expect(typeof customer[k], k).toBe('number');
    // only user tables with a schema entry
    expect(c.tables!.every((t) => t.num > 0 && !t.name.startsWith('_'))).toBe(true);
    // sports2020 has fewer tables than the default -tablerangesize (50): every table is tracked
    expect(c.tableRange).toMatchObject({ base: 1, size: 50, untrackedCount: 0, untracked: [] });
    expect(c.tableRange!.userTables).toBeGreaterThan(20);
    expect(c.tableRange!.highest).toBeGreaterThanOrEqual(c.tableRange!.userTables);
  });

  it('reports the activity of the own connection of a single-user database', async () => {
    const a = await sample('userActivity');
    const me = a.userActivity!.find((u) => u.self)!;
    expect(me).toBeDefined();
    await b.request('query.count', { db, table: 'Item' });
    const c = await b.request<MonitorSample>('monitor.sample', { db, sections: 'userActivity', drillUsers: String(me.usr) });
    const meC = c.userActivity!.find((u) => u.usr === me.usr)!;
    expect(meC.reads).toBeGreaterThan(me.reads);
    expect(c.userTables!.some((t) => t.name === 'Item' && t.reads > 0)).toBe(true);
  });

  it('only returns the sections asked for', async () => {
    const s = await sample('locks');
    expect(Array.isArray(s.locks)).toBe(true);
    expect(s.users).toBeUndefined();
    expect(s.areas).toBeUndefined();
    expect(s.tables).toBeUndefined();
    expect(s.userActivity).toBeUndefined();
  });
});
