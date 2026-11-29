import type { TableActivity, TableRange } from './types';

/** The four counters of _TableStat, one chart each */
export const TABLE_COUNTERS = ['reads', 'creates', 'updates', 'deletes'] as const;
export type TableCounter = (typeof TABLE_COUNTERS)[number];

export const TABLE_COUNTER_LABELS: Record<TableCounter, string> = {
  reads: 'Record reads',
  creates: 'Records created',
  updates: 'Records updated',
  deletes: 'Records deleted',
};

export const DEFAULT_TOP_TABLES = 15;
export const MAX_TOP_TABLES = 100;
/** Top N offered in the monitor toolbar (the setting may add another value) */
export const TOP_TABLES_CHOICES = [5, 10, 15, 20, 30, 50] as const;

/** A top N from the webview or the settings: a whole number from 1 to 100; anything else is refused */
export function parseTopTables(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= MAX_TOP_TABLES ? v : undefined;
}

export interface RankedTable {
  name: string;
  num: number;
  value: number;
}

/** The n tables with the highest value of a counter, highest first; ties by name, zero and unknown values left out */
export function rankTables(tables: readonly TableActivity[] | undefined, counter: TableCounter, n: number): RankedTable[] {
  return (tables ?? [])
    .map((t) => ({ name: t.name, num: t.num, value: Number(t[counter] ?? 0) }))
    .filter((t) => Number.isFinite(t.value) && t.value > 0)
    .sort((a, b) => b.value - a.value || a.name.localeCompare(b.name))
    .slice(0, Math.max(0, n));
}

/** Startup parameter that tracks every user table, or undefined when every table is tracked */
export function rangeAdvice(r: TableRange | undefined): string | undefined {
  if (!r || r.untrackedCount <= 0) return undefined;
  const names = r.untracked.slice(0, 5).join(', ') + (r.untrackedCount > 5 ? ', …' : '');
  const size = r.highest - r.base + 1;
  const fix = r.base > 1 ? `-basetable 1 -tablerangesize ${r.highest}` : `-tablerangesize ${size}`;
  return `${r.untrackedCount} of ${r.userTables} tables are not tracked (${names}): _TableStat covers tables ${r.base} to ${r.base + r.size - 1}. Start the database with ${fix}.`;
}

/** CSV of the table activity: one row per table */
export function tablesToCsv(tables: readonly TableActivity[] | undefined): string {
  const q = (s: string) => (/[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
  const rows = [...(tables ?? [])].sort((a, b) => a.name.localeCompare(b.name));
  return ['table,number,' + TABLE_COUNTERS.join(','), ...rows.map((t) => [q(t.name), t.num, ...TABLE_COUNTERS.map((c) => t[c] ?? '')].join(','))].join('\r\n') + '\r\n';
}
