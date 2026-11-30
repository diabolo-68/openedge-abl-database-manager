/**
 * User activity of the database monitor: the counters of each client connection (since it connected), grouped by
 * connection, user name, machine or client type, as totals or per second, and the drill-down to the tables of a
 * user or the users of a table. Pure (unit tested); shared by the extension and the webview.
 */
import type { MonitorSample, TableActivity, UserActivity, UserTableActivity } from './types';

export const GROUP_BY = ['connection', 'name', 'machine', 'clientType'] as const;
export type GroupBy = (typeof GROUP_BY)[number];

export const GROUP_BY_LABELS: Record<GroupBy, string> = {
  connection: 'Connection',
  name: 'User name',
  machine: 'Machine',
  clientType: 'Client type',
};

export function isGroupBy(v: unknown): v is GroupBy {
  return typeof v === 'string' && (GROUP_BY as readonly string[]).includes(v);
}

/** The counters with a chart: record activity (_UserTableStat) and I/O (_UserIO) */
export const USER_COUNTERS = ['reads', 'creates', 'updates', 'deletes', 'dbAccess', 'dbReads'] as const;
/** The optional snapshot charts: locks held now, oldest open transaction (seconds) */
export const SNAPSHOT_COUNTERS = ['locks', 'transaction'] as const;
export type UserCounter = (typeof USER_COUNTERS)[number] | (typeof SNAPSHOT_COUNTERS)[number];

export const USER_COUNTER_LABELS: Record<UserCounter, string> = {
  reads: 'Record reads',
  creates: 'Records created',
  updates: 'Records updated',
  deletes: 'Records deleted',
  dbAccess: 'Database accesses',
  dbReads: 'Disk reads',
  locks: 'Locks held now',
  transaction: 'Oldest open transaction (s)',
};

/** Counters that are totals (or rates); the snapshots are values of now */
const CUMULATIVE = ['reads', 'creates', 'updates', 'deletes', 'dbAccess', 'dbReads', 'dbWrites'] as const;
type Cumulative = (typeof CUMULATIVE)[number];
const RECORD_COUNTERS = ['reads', 'creates', 'updates', 'deletes'] as const;

/** Options of the User activity page, chosen in the toolbar */
export interface UserOptions {
  groupBy: GroupBy;
  /** per second instead of totals since the connection started */
  rate: boolean;
  /** the optional locks / transaction charts */
  snapshots: boolean;
}

export const DEFAULT_USER_OPTIONS: UserOptions = { groupBy: 'connection', rate: false, snapshots: false };

/** Options from the webview: unknown fields ignored, wrong types refused */
export function parseUserOptions(v: unknown, current: UserOptions): UserOptions | undefined {
  if (!v || typeof v !== 'object') return undefined;
  const o = v as Record<string, unknown>;
  if (o.groupBy !== undefined && !isGroupBy(o.groupBy)) return undefined;
  if ((o.rate !== undefined && typeof o.rate !== 'boolean') || (o.snapshots !== undefined && typeof o.snapshots !== 'boolean')) return undefined;
  return { groupBy: (o.groupBy as GroupBy) ?? current.groupBy, rate: (o.rate as boolean) ?? current.rate, snapshots: (o.snapshots as boolean) ?? current.snapshots };
}

/** Drill-down: the tables of a group of connections, or the connections that use a table */
export type Drill = { kind: 'users'; label: string; usrs: number[] } | { kind: 'table'; table: string; num: number };

/** A drill-down from the webview, checked (whole user / table numbers, at most 1000 connections) */
export function parseDrill(v: unknown): Drill | undefined {
  if (!v || typeof v !== 'object') return undefined;
  const d = v as Record<string, unknown>;
  const whole = (n: unknown) => typeof n === 'number' && Number.isInteger(n) && n >= 0;
  if (d.kind === 'users' && typeof d.label === 'string' && Array.isArray(d.usrs) && d.usrs.length > 0 && d.usrs.length <= 1000 && d.usrs.every(whole))
    return { kind: 'users', label: d.label, usrs: d.usrs as number[] };
  if (d.kind === 'table' && typeof d.table === 'string' && whole(d.num) && (d.num as number) > 0) return { kind: 'table', table: d.table, num: d.num as number };
  return undefined;
}

/** The parameters of monitor.sample for a drill-down */
export function drillParams(d: Drill | undefined): { drillUsers?: string; drillTable?: number } {
  if (!d) return {};
  return d.kind === 'users' ? { drillUsers: d.usrs.join(',') } : { drillTable: d.num };
}

/** Same drill-down (the rates of the drill-down need two samples of the same one) */
export function drillKey(d: Drill | undefined): string {
  return !d ? '' : d.kind === 'users' ? `users:${[...d.usrs].sort((a, b) => a - b).join(',')}` : `table:${d.num}`;
}

/** The bar label of a connection or group */
export function groupLabel(u: UserActivity, by: GroupBy): string {
  switch (by) {
    case 'connection':
      return `${u.name || '(no name)'} #${u.usr}${u.self ? ' (this monitor)' : ''}`;
    case 'name':
      return u.name || '(no name)';
    case 'machine':
      return u.ip || u.device || '(local)';
    case 'clientType':
      return u.clientType || u.type || '(unknown)';
  }
}

export interface UserGroup {
  label: string;
  usrs: number[];
  /** connections in the group */
  connections: number;
  reads: number;
  creates: number;
  updates: number;
  deletes: number;
  dbAccess: number;
  dbReads: number;
  dbWrites: number;
  /** snapshots: the sum of the locks, the oldest transaction of the group */
  locks?: number;
  transaction?: number;
  /** earliest login of the group */
  loginTime?: string;
}

/** Connections added up per group (sorted by label) */
export function groupUsers(users: readonly UserActivity[] | undefined, by: GroupBy): UserGroup[] {
  const groups = new Map<string, UserGroup>();
  for (const u of users ?? []) {
    const label = groupLabel(u, by);
    let g = groups.get(label);
    if (!g) {
      g = { label, usrs: [], connections: 0, reads: 0, creates: 0, updates: 0, deletes: 0, dbAccess: 0, dbReads: 0, dbWrites: 0 };
      groups.set(label, g);
    }
    g.usrs.push(u.usr);
    g.connections++;
    for (const c of CUMULATIVE) g[c] += num(u[c]);
    if (u.locks !== undefined) g.locks = (g.locks ?? 0) + num(u.locks);
    if (u.transaction !== undefined && u.transaction !== null) g.transaction = Math.max(g.transaction ?? 0, num(u.transaction));
    if (u.loginTime && (!g.loginTime || Date.parse(u.loginTime) < Date.parse(g.loginTime))) g.loginTime = u.loginTime;
  }
  return [...groups.values()].sort((a, b) => a.label.localeCompare(b.label));
}

function num(v: unknown): number {
  const n = Number(v ?? 0);
  return Number.isFinite(n) ? n : 0;
}

/** Buffer hit rate of a connection or group in %: 1 − disk reads / database accesses; undefined without accesses */
export function hitRate(g: { dbAccess: number | null; dbReads: number | null }): number | undefined {
  const access = num(g.dbAccess);
  if (!(access > 0)) return undefined;
  return Math.max(0, Math.min(100, Math.round((1 - num(g.dbReads) / access) * 1000) / 10));
}

export interface Ranked {
  label: string;
  value: number;
}

/** The n items with the highest value, highest first; ties by label, zero and unknown values left out */
export function rankBy<T extends { label: string }>(items: readonly T[], value: (t: T) => number | undefined, n: number): (Ranked & { item: T })[] {
  return items
    .map((item) => ({ label: item.label, value: Number(value(item) ?? 0), item }))
    .filter((r) => Number.isFinite(r.value) && r.value > 0)
    .sort((a, b) => b.value - a.value || a.label.localeCompare(b.label))
    .slice(0, Math.max(0, n));
}

/** Same connection in two samples: the user number can be reused by a new connection, the login time tells */
function sameConnection(a: UserActivity | undefined, b: UserActivity): boolean {
  return !!a && a.loginTime === b.loginTime && a.name === b.name;
}

export interface UserRates {
  /** connections present in both samples, with the counters per second; new connections are left out */
  users: UserActivity[];
  /** the drill-down per second (only when both samples have the same one) */
  userTables?: UserTableActivity[];
  seconds: number;
}

/**
 * Counters per second between two samples. A connection that is new (or reconnected) since the previous sample has no
 * rate yet; a counter that went down (a reset) is taken as 0. Snapshots are kept as they are (values of now).
 */
export function userRates(prev: MonitorSample | undefined, cur: MonitorSample): UserRates | undefined {
  if (!prev?.userActivity || !cur.userActivity) return undefined;
  const seconds = (Date.parse(cur.time) - Date.parse(prev.time)) / 1000;
  if (!(seconds > 0)) return undefined;
  const before = new Map(prev.userActivity.map((u) => [u.usr, u]));
  const per = (a: unknown, b: unknown) => Math.max(0, (num(a) - num(b)) / seconds);
  const kept = new Set<number>();
  const users: UserActivity[] = [];
  for (const u of cur.userActivity) {
    const p = before.get(u.usr);
    if (!sameConnection(p, u)) continue;
    kept.add(u.usr);
    const r: UserActivity = { ...u };
    for (const c of CUMULATIVE) (r as unknown as Record<Cumulative, number>)[c] = per(u[c], p![c]);
    users.push(r);
  }
  let userTables: UserTableActivity[] | undefined;
  if (cur.userTables && prev.userTables && cur.drill === prev.drill) {
    // the rows without activity are not sent: a missing row of a kept connection was 0
    const was = new Map(prev.userTables.map((t) => [`${t.usr}|${t.num}`, t]));
    userTables = cur.userTables
      .filter((t) => kept.has(t.usr))
      .map((t) => {
        const p = was.get(`${t.usr}|${t.num}`);
        const r = { ...t };
        for (const c of RECORD_COUNTERS) r[c] = per(t[c], p?.[c]);
        return r;
      });
  }
  return { users, userTables, seconds };
}

/** Drill-down to a group of connections: their record activity added up per table (for the table charts) */
export function tablesOfUsers(rows: readonly UserTableActivity[] | undefined, usrs: readonly number[]): TableActivity[] {
  const wanted = new Set(usrs);
  const byTable = new Map<number, TableActivity>();
  for (const r of rows ?? []) {
    if (!wanted.has(r.usr)) continue;
    let t = byTable.get(r.num);
    if (!t) {
      t = { num: r.num, name: r.name, reads: 0, creates: 0, updates: 0, deletes: 0 };
      byTable.set(r.num, t);
    }
    for (const c of RECORD_COUNTERS) t[c] = num(t[c]) + num(r[c]);
  }
  return [...byTable.values()];
}

/** Drill-down to a table: the record activity of the connections on it, grouped like the main charts */
export function usersOfTable(rows: readonly UserTableActivity[] | undefined, users: readonly UserActivity[] | undefined, table: number, by: GroupBy): UserGroup[] {
  const of = new Map((rows ?? []).filter((r) => r.num === table).map((r) => [r.usr, r]));
  const onTable = (users ?? [])
    .filter((u) => of.has(u.usr))
    .map((u) => {
      const r = of.get(u.usr)!;
      return { ...u, reads: r.reads, creates: r.creates, updates: r.updates, deletes: r.deletes, dbAccess: null, dbReads: null, dbWrites: null, locks: undefined, transaction: undefined };
    });
  return groupUsers(onTable, by);
}

/** CSV of the user activity: one row per connection */
export function usersToCsv(users: readonly UserActivity[] | undefined): string {
  const q = (s: unknown) => {
    const t = s === null || s === undefined ? '' : String(s);
    return /[",\r\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t;
  };
  const cols = ['usr', 'name', 'type', 'clientType', 'ip', 'device', 'pid', 'loginTime', 'userMisc', 'reads', 'creates', 'updates', 'deletes', 'dbAccess', 'dbReads', 'dbWrites', 'locks', 'transaction'] as const;
  const rows = [...(users ?? [])].sort((a, b) => a.usr - b.usr);
  return [cols.join(','), ...rows.map((u) => cols.map((c) => q(u[c])).join(','))].join('\r\n') + '\r\n';
}
