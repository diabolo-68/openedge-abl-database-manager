/** Pure helpers of the data grid (no DOM) — unit tested. */
import type { TableLayout } from '../src/data/messages';
import type { QueryColumn, QueryRow } from '../src/query/types';

/** Columns in display order with hidden ones removed. */
export function visibleColumns(columns: QueryColumn[], layout: TableLayout): QueryColumn[] {
  const hidden = new Set(layout.hidden);
  return orderColumns(columns, layout.order).filter((c) => !hidden.has(c.key) && !hidden.has(c.field));
}

/** Applies the saved order; unknown keys keep their schema order after the ordered ones. */
export function orderColumns(columns: QueryColumn[], order: string[]): QueryColumn[] {
  if (!order.length) return columns;
  const pos = new Map(order.map((k, i) => [k, i]));
  const rank = (c: QueryColumn) => pos.get(c.key) ?? pos.get(c.field) ?? Number.MAX_SAFE_INTEGER;
  return columns
    .map((c, i) => ({ c, i }))
    .sort((a, b) => rank(a.c) - rank(b.c) || a.i - b.i)
    .map((x) => x.c);
}

/** Moves a field one position up/down in the layout order (extent elements move together). */
export function moveField(columns: QueryColumn[], layout: TableLayout, field: string, delta: -1 | 1): TableLayout {
  const fields = [...new Set(orderColumns(columns, layout.order).map((c) => c.field))];
  const i = fields.indexOf(field);
  const j = i + delta;
  if (i < 0 || j < 0 || j >= fields.length) return layout;
  [fields[i], fields[j]] = [fields[j], fields[i]];
  return { ...layout, order: fields };
}

export function toggleHidden(layout: TableLayout, field: string, hidden: boolean): TableLayout {
  const set = new Set(layout.hidden);
  if (hidden) set.add(field);
  else set.delete(field);
  return { ...layout, hidden: [...set] };
}

export function setFormat(layout: TableLayout, field: string, format: string): TableLayout {
  const formats = { ...layout.formats };
  if (format.trim()) formats[field] = format.trim();
  else delete formats[field];
  return { ...layout, formats };
}

/** Selection model: indexes into the loaded rows */
export class Selection {
  private readonly set = new Set<number>();
  private anchor = -1;

  get size(): number {
    return this.set.size;
  }

  has(i: number): boolean {
    return this.set.has(i);
  }

  indexes(): number[] {
    return [...this.set].sort((a, b) => a - b);
  }

  clear(): void {
    this.set.clear();
    this.anchor = -1;
  }

  /** click semantics: plain = single, ctrl = toggle, shift = range from anchor */
  click(i: number, ctrl: boolean, shift: boolean): void {
    if (shift && this.anchor >= 0) {
      if (!ctrl) this.set.clear();
      const [a, b] = this.anchor < i ? [this.anchor, i] : [i, this.anchor];
      for (let k = a; k <= b; k++) this.set.add(k);
      return;
    }
    if (ctrl) {
      if (this.set.has(i)) this.set.delete(i);
      else this.set.add(i);
    } else {
      this.set.clear();
      this.set.add(i);
    }
    this.anchor = i;
  }

  selectAll(count: number): void {
    this.set.clear();
    for (let i = 0; i < count; i++) this.set.add(i);
  }
}

function tsvCell(v: string): string {
  return /[\t\n\r"]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v;
}

/** Tab separated text (with header) of rows, for the clipboard / Excel */
export function rowsToTsv(columns: QueryColumn[], allColumns: QueryColumn[], rows: QueryRow[], header = true): string {
  const idx = columns.map((c) => allColumns.findIndex((a) => a.key === c.key));
  const lines: string[] = [];
  if (header) lines.push(columns.map((c) => tsvCell(c.key)).join('\t'));
  for (const r of rows) lines.push(idx.map((i) => tsvCell(r.v[i] === null || r.v[i] === undefined ? '?' : String(r.v[i]))).join('\t'));
  return lines.join('\n');
}

export interface Aggregate {
  count: number;
  sum: number;
  min: number;
  max: number;
  avg: number;
}

/** Sum / min / max / avg of a numeric column over rows (unknown values ignored) */
export function aggregate(rows: QueryRow[], colIndex: number): Aggregate | undefined {
  const nums = rows.map((r) => r.v[colIndex]).filter((v): v is number => typeof v === 'number');
  if (!nums.length) return undefined;
  const sum = nums.reduce((a, b) => a + b, 0);
  return { count: nums.length, sum, min: Math.min(...nums), max: Math.max(...nums), avg: sum / nums.length };
}

export function isNumericType(type: string): boolean {
  return ['integer', 'int64', 'decimal'].includes(type.toLowerCase());
}

/** History navigation: returns the next index (-1 = the text being typed) */
export function historyStep(current: number, delta: number, length: number): number {
  return Math.max(-1, Math.min(length - 1, current + delta));
}

/** Raw display of a value: numbers as they are, ISO dates, logical true/false, unknown as ? */
export function rawText(v: unknown): string {
  if (v === null || v === undefined) return '?';
  if (typeof v === 'boolean') return v ? 'true' : 'false';
  return String(v);
}
