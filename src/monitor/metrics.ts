/**
 * Turns monitor samples (cumulative VST counters) into chart points (rates per second, ratios, gauges),
 * keeps a bounded history, exports CSV and checks thresholds. Pure module (unit tested, used by the webview too).
 */
import type { MonitorSample } from './types';

export type MetricId =
  | 'commits'
  | 'undos'
  | 'recReads'
  | 'recUpdates'
  | 'recCreates'
  | 'recDeletes'
  | 'dbReads'
  | 'dbWrites'
  | 'bufferHit'
  | 'bufferUse'
  | 'biWrites'
  | 'aiWrites'
  | 'users'
  | 'openTransactions'
  | 'oldestTransaction'
  | 'lockTableUse'
  | 'lockWaits';

export interface MetricInfo {
  label: string;
  unit: '/s' | '%' | '' | 's';
}

export const METRICS: Record<MetricId, MetricInfo> = {
  commits: { label: 'Commits', unit: '/s' },
  undos: { label: 'Undos', unit: '/s' },
  recReads: { label: 'Reads', unit: '/s' },
  recUpdates: { label: 'Updates', unit: '/s' },
  recCreates: { label: 'Creates', unit: '/s' },
  recDeletes: { label: 'Deletes', unit: '/s' },
  dbReads: { label: 'DB reads', unit: '/s' },
  dbWrites: { label: 'DB writes', unit: '/s' },
  bufferHit: { label: 'Buffer hits', unit: '%' },
  bufferUse: { label: 'Buffers used', unit: '%' },
  biWrites: { label: 'BI writes', unit: '/s' },
  aiWrites: { label: 'AI writes', unit: '/s' },
  users: { label: 'Users', unit: '' },
  openTransactions: { label: 'Open transactions', unit: '' },
  oldestTransaction: { label: 'Oldest transaction', unit: 's' },
  lockTableUse: { label: 'Lock table used', unit: '%' },
  lockWaits: { label: 'Lock waits', unit: '/s' },
};

export interface ChartDef {
  id: string;
  title: string;
  metrics: MetricId[];
  /** fixed 0..100 scale */
  percent?: boolean;
}

export const CHARTS: ChartDef[] = [
  { id: 'transactions', title: 'Transactions per second', metrics: ['commits', 'undos'] },
  { id: 'records', title: 'Record activity per second', metrics: ['recReads', 'recUpdates', 'recCreates', 'recDeletes'] },
  { id: 'io', title: 'Database I/O per second', metrics: ['dbReads', 'dbWrites'] },
  { id: 'buffers', title: 'Buffer pool', metrics: ['bufferHit', 'bufferUse'], percent: true },
  { id: 'logs', title: 'BI / AI writes per second', metrics: ['biWrites', 'aiWrites'] },
  { id: 'users', title: 'Users and transactions', metrics: ['users', 'openTransactions'] },
  { id: 'locks', title: 'Locks', metrics: ['lockTableUse', 'lockWaits'] },
];

export interface MetricPoint {
  /** epoch ms */
  t: number;
  values: Partial<Record<MetricId, number | null>>;
  /** use in % of the storage areas made of fixed extents only (areas with a variable extent grow) */
  areas: Record<string, number>;
}

const COUNTER_RATES: [MetricId, string][] = [
  ['commits', 'commits'],
  ['undos', 'undos'],
  ['recReads', 'recReads'],
  ['recUpdates', 'recUpdates'],
  ['recCreates', 'recCreates'],
  ['recDeletes', 'recDeletes'],
  ['dbReads', 'dbReads'],
  ['dbWrites', 'dbWrites'],
  ['biWrites', 'biWrites'],
  ['aiWrites', 'aiWrites'],
];

const round = (n: number, d = 2) => Math.round(n * 10 ** d) / 10 ** d;

function delta(prev: MonitorSample, cur: MonitorSample, key: string): number | null {
  const a = prev.counters[key];
  const b = cur.counters[key];
  if (typeof a !== 'number' || typeof b !== 'number' || b < a) return null; // missing or counter reset (restart)
  return b - a;
}

/** Point of the current sample; rates need the previous sample (null for the first one) */
export function toPoint(prev: MonitorSample | undefined, cur: MonitorSample): MetricPoint {
  const t = Date.parse(cur.time);
  const values: MetricPoint['values'] = {};
  const seconds = prev ? (t - Date.parse(prev.time)) / 1000 : 0;
  for (const [id, key] of COUNTER_RATES) {
    const d = prev && seconds > 0 ? delta(prev, cur, key) : null;
    values[id] = d === null ? null : round(d / seconds);
  }
  // buffer hit ratio over the interval (logical reads served without an OS read)
  const logical = prev ? delta(prev, cur, 'logicalReads') : null;
  const os = prev ? delta(prev, cur, 'osReads') : null;
  values.bufferHit = logical === null || os === null ? null : logical === 0 ? 100 : round(Math.max(0, Math.min(100, ((logical - os) / logical) * 100)), 1);
  const st = cur.status;
  values.bufferUse = st.totalBuffers ? round(((st.usedBuffers ?? 0) / st.totalBuffers) * 100, 1) : null;
  values.users = st.users ?? null;
  values.openTransactions = st.openTransactions ?? (cur.transactions ? cur.transactions.length : null);
  values.oldestTransaction = cur.transactions?.length ? Math.max(...cur.transactions.map((x) => x.duration ?? 0)) : cur.transactions ? 0 : null;
  values.lockTableUse = st.lockTableSize ? round(((st.numLocks ?? 0) / st.lockTableSize) * 100, 1) : null;
  const waits = ['lockShareWaits', 'lockExclWaits', 'lockUpgWaits', 'lockRecGetWaits'].map((k) => (prev ? delta(prev, cur, k) : null));
  values.lockWaits = prev && seconds > 0 && waits.every((w) => w !== null) ? round((waits as number[]).reduce((a, b) => a + b, 0) / seconds) : null;
  const areas: Record<string, number> = {};
  for (const a of cur.areas ?? []) if (a.totalBlocks > 0 && !a.variable) areas[a.name] = round((a.hiWater / a.totalBlocks) * 100, 1);
  return { t, values, areas };
}

/** History of points, bounded by age */
export class MetricHistory {
  readonly points: MetricPoint[] = [];
  constructor(public maxMinutes = 60) {}

  add(p: MetricPoint): void {
    this.points.push(p);
    const limit = p.t - this.maxMinutes * 60_000;
    while (this.points.length && this.points[0].t < limit) this.points.shift();
  }

  /** points of the last `ms` milliseconds (all when ms is 0) */
  window(ms: number): MetricPoint[] {
    if (!ms || !this.points.length) return [...this.points];
    const from = this.points[this.points.length - 1].t - ms;
    return this.points.filter((p) => p.t >= from);
  }

  get last(): MetricPoint | undefined {
    return this.points[this.points.length - 1];
  }
}

/** CSV of points: time + every metric + one column per storage area */
export function pointsToCsv(points: MetricPoint[]): string {
  const ids = Object.keys(METRICS) as MetricId[];
  const areas = [...new Set(points.flatMap((p) => Object.keys(p.areas)))].sort();
  const esc = (s: string) => (/[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
  const head = ['time', ...ids.map((id) => `${METRICS[id].label} (${METRICS[id].unit || 'count'})`), ...areas.map((a) => `Area ${a} (%)`)];
  const lines = points.map((p) => [new Date(p.t).toISOString(), ...ids.map((id) => p.values[id] ?? ''), ...areas.map((a) => p.areas[a] ?? '')].map((v) => esc(String(v))).join(','));
  return [head.map(esc).join(','), ...lines].join('\r\n') + '\r\n';
}

export interface Thresholds {
  /** warn when buffer hits fall below (%) */
  bufferHitMin?: number;
  /** warn when the lock table use exceeds (%) */
  lockTableMax?: number;
  /** warn when a storage area use exceeds (%) */
  areaMax?: number;
  /** warn when the oldest transaction is older than (s) */
  transactionMaxSeconds?: number;
}

export const DEFAULT_THRESHOLDS: Thresholds = { bufferHitMin: 90, lockTableMax: 80, areaMax: 90, transactionMaxSeconds: 600 };

export function warnings(p: MetricPoint | undefined, th: Thresholds): string[] {
  if (!p) return [];
  const out: string[] = [];
  const v = p.values;
  if (th.bufferHitMin !== undefined && v.bufferHit != null && v.bufferHit < th.bufferHitMin) out.push(`buffer hits ${v.bufferHit}% < ${th.bufferHitMin}%`);
  if (th.lockTableMax !== undefined && v.lockTableUse != null && v.lockTableUse > th.lockTableMax) out.push(`lock table ${v.lockTableUse}% > ${th.lockTableMax}%`);
  if (th.transactionMaxSeconds !== undefined && v.oldestTransaction != null && v.oldestTransaction > th.transactionMaxSeconds)
    out.push(`transaction open for ${v.oldestTransaction}s`);
  if (th.areaMax !== undefined) for (const [a, pct] of Object.entries(p.areas)) if (pct > th.areaMax) out.push(`area "${a}" ${pct}% full`);
  return out;
}

/** "3d 4h", "2h 05m", "4m 10s" */
export function formatDuration(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (d) return `${d}d ${h}h`;
  if (h) return `${h}h ${String(m).padStart(2, '0')}m`;
  return `${m}m ${String(s % 60).padStart(2, '0')}s`;
}
