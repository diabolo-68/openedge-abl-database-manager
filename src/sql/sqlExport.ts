/** SQL results as CSV, TSV (clipboard), JSON or XLSX. Pure (unit tested). */
import { buildXlsx } from '../export/xlsx';
import type { QueryColumn, QueryRow } from '../query/types';
import type { SqlColumn, SqlValue } from './sqlEngine';

export type SqlExportFormat = 'csv' | 'json' | 'xlsx';

function text(v: SqlValue): string {
  return v === null ? '' : String(v);
}

function csvField(s: string, sep: string): string {
  return s.includes(sep) || /["\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function resultToCsv(columns: SqlColumn[], rows: SqlValue[][], sep = ','): string {
  return [columns.map((c) => csvField(c.label || c.name, sep)).join(sep), ...rows.map((r) => r.map((v) => csvField(text(v), sep)).join(sep))].join('\r\n') + '\r\n';
}

/** Tab-separated, for pasting into a spreadsheet */
export function resultToTsv(columns: SqlColumn[], rows: SqlValue[][]): string {
  const clean = (s: string) => s.replace(/[\t\r\n]+/g, ' ');
  return [columns.map((c) => clean(c.label || c.name)).join('\t'), ...rows.map((r) => r.map((v) => clean(text(v))).join('\t'))].join('\n');
}

/** One object per row; numeric columns as numbers when they fit */
export function resultToJson(columns: SqlColumn[], rows: SqlValue[][]): string {
  const objects = rows.map((r) =>
    Object.fromEntries(
      columns.map((c, i) => {
        const v = r[i];
        // decimals arrive as text (exact); as JSON numbers while they have at most 15 significant digits
        const n = typeof v === 'string' && c.numeric && v.trim() !== '' ? Number(v) : NaN;
        return [c.label || c.name, Number.isFinite(n) && v!.toString().replace(/[-.]/g, '').replace(/^0+/, '').length <= 15 ? n : v];
      }),
    ),
  );
  return JSON.stringify(objects, null, 2) + '\n';
}

export function resultToXlsx(sheet: string, columns: SqlColumn[], rows: SqlValue[][]): Buffer {
  const cols: QueryColumn[] = columns.map((c) => ({ key: c.label || c.name, field: c.name, index: 0, type: c.numeric ? 'decimal' : 'character', format: '', label: c.label }));
  const qrows: QueryRow[] = rows.map((r, i) => ({ r: '', i, v: r.map((v, k) => (columns[k].numeric && typeof v === 'string' && v !== '' && Number.isFinite(Number(v)) ? Number(v) : v)), d: r.map(text) }));
  return buildXlsx(sheet.slice(0, 31) || 'Result', cols, qrows);
}
