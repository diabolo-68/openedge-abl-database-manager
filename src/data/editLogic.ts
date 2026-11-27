/** Pure editing helpers shared by the extension and the webviews. */
import { parseDate } from '../query/queryBuilder';
import type { FieldInfo } from '../schema/types';
import type { EditorRecord } from './messages';

export const MULTIPLE = Symbol('multiple values');

export function isLob(type: string): boolean {
  return ['blob', 'clob', 'raw'].includes(type.toLowerCase());
}

/** Keys of a field: name, or name[1..n] for extents */
export function fieldKeys(f: FieldInfo): string[] {
  return f.extent > 0 ? Array.from({ length: f.extent }, (_, i) => `${f.name}[${i + 1}]`) : [f.name];
}

/** Value of `field` or `field[n]` in a record's values */
export function valueOf(values: Record<string, unknown>, key: string): unknown {
  const m = /^(.+)\[(\d+)\]$/.exec(key);
  if (!m) return values[key];
  const arr = values[m[1]];
  return Array.isArray(arr) ? arr[Number(m[2]) - 1] : undefined;
}

/** For multi-record editing: per key the common value or MULTIPLE */
export function commonValues(records: EditorRecord[], fields: FieldInfo[]): Map<string, unknown | typeof MULTIPLE> {
  const out = new Map<string, unknown | typeof MULTIPLE>();
  for (const f of fields) {
    for (const key of fieldKeys(f)) {
      const vals = records.map((r) => valueOf(r.values, key));
      const first = JSON.stringify(vals[0] ?? null);
      out.set(key, vals.every((v) => JSON.stringify(v ?? null) === first) ? (vals[0] ?? null) : MULTIPLE);
    }
  }
  return out;
}

/** Original values of the changed keys, for the optimistic lock check */
export function originalFor(record: EditorRecord, changes: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(changes)) {
    const v = valueOf(record.values, key);
    out[key] = v === undefined ? null : v;
  }
  return out;
}

export class InputError extends Error {
  constructor(
    message: string,
    readonly key: string,
  ) {
    super(message);
    this.name = 'InputError';
  }
}

/** Converts the text typed in an input to the typed JSON value sent to the backend */
export function parseInput(type: string, text: string, key = '', mandatory = false): unknown {
  const t = type.toLowerCase();
  const v = text;
  if (t === 'character' || t === 'longchar') {
    if (v === '?' && !mandatory) return null;
    return v;
  }
  const trimmed = v.trim();
  if (trimmed === '' || trimmed === '?') {
    if (mandatory) throw new InputError(`${key || 'value'} is mandatory`, key);
    return null;
  }
  if (t === 'integer' || t === 'int64' || t === 'recid') {
    const n = trimmed.replace(/[\s']/g, '');
    if (!/^[-+]?\d+$/.test(n)) throw new InputError(`${key}: '${text}' is not an integer`, key);
    const num = Number(n);
    if (t === 'integer' && (num > 2147483647 || num < -2147483648)) throw new InputError(`${key}: ${n} is out of range for an integer`, key);
    return num;
  }
  if (t === 'decimal') {
    const n = trimmed.replace(/[\s']/g, '').replace(',', '.');
    if (!/^[-+]?(\d+(\.\d*)?|\.\d+)$/.test(n)) throw new InputError(`${key}: '${text}' is not a number`, key);
    return Number(n);
  }
  if (t === 'logical') {
    const l = trimmed.toLowerCase();
    if (['yes', 'true', 'y', '1'].includes(l)) return true;
    if (['no', 'false', 'n', '0'].includes(l)) return false;
    throw new InputError(`${key}: '${text}' is not yes/no`, key);
  }
  if (t === 'date') {
    const d = parseDate(trimmed);
    if (!d) throw new InputError(`${key}: '${text}' is not a date (yyyy-mm-dd)`, key);
    return `${d.y}-${String(d.m).padStart(2, '0')}-${String(d.d).padStart(2, '0')}`;
  }
  if (t === 'datetime' || t === 'datetime-tz') {
    const m = /^(\d{4}-\d{2}-\d{2})(?:[T ](\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?))?([+-]\d{2}:\d{2}|Z)?$/.exec(trimmed);
    if (!m || !parseDate(m[1])) throw new InputError(`${key}: '${text}' is not a date-time (yyyy-mm-ddThh:mm:ss)`, key);
    return `${m[1]}T${m[2] ?? '00:00:00'}${m[3] ?? ''}`;
  }
  return v;
}

/** Text shown in an input for a raw value */
export function formatInput(type: string, value: unknown): string {
  if (value === null || value === undefined) return type.toLowerCase() === 'character' ? '' : '';
  if (typeof value === 'boolean') return value ? 'yes' : 'no';
  return String(value);
}

/** Values for a clone: all non-LOB fields of the source, overlaid with the changes */
export function cloneValues(source: EditorRecord, fields: FieldInfo[], changes: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const f of fields) {
    if (isLob(f.type)) continue;
    if (f.name in source.values) out[f.name] = source.values[f.name];
  }
  for (const [k, v] of Object.entries(changes)) {
    const m = /^(.+)\[(\d+)\]$/.exec(k);
    if (m && Array.isArray(out[m[1]])) {
      const arr = [...(out[m[1]] as unknown[])];
      arr[Number(m[2]) - 1] = v;
      out[m[1]] = arr;
    } else out[k] = v;
  }
  return out;
}
