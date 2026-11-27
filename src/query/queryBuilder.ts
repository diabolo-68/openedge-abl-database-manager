/**
 * Builds ABL WHERE phrases from DataDigger style column filters.
 *
 * Column filter syntax (per column, like DataDigger):
 *   abc        character: BEGINS "abc"; other types: = abc
 *   *abc*      MATCHES "*abc*" (character)
 *   = <> < <= > >= !=   explicit operator, e.g. ">= 100", "<> ''"
 *   !abc       negation: character NOT BEGINS, others <>
 *   ?          unknown value
 *   a..b       range (>= a and <= b)
 * Date values accept yyyy-mm-dd, dd/mm/yyyy, dd.mm.yyyy and mm/dd/yyyy (dateFormat 'mdy').
 */
export type AblType = 'character' | 'integer' | 'int64' | 'decimal' | 'logical' | 'date' | 'datetime' | 'datetime-tz' | string;

export interface FilterColumn {
  /** Field name */
  field: string;
  type: AblType;
  /** extent element (1-based), 0 for non-extent */
  index?: number;
}

export interface ColumnFilter extends FilterColumn {
  value: string;
}

export class FilterError extends Error {
  constructor(
    message: string,
    readonly field: string,
  ) {
    super(message);
    this.name = 'FilterError';
  }
}

/** ABL string literal with embedded quotes doubled and tildes escaped */
export function ablQuote(text: string): string {
  return '"' + text.replace(/~/g, '~~').replace(/"/g, '""') + '"';
}

/** Adds a missing closing double quote (DataDigger "complete missing quotes") */
export function fixQuotes(where: string): string {
  let inQuote = false;
  for (let i = 0; i < where.length; i++) {
    const ch = where[i];
    if (ch === '~') {
      i++;
      continue;
    }
    if (ch === '"') {
      if (inQuote && where[i + 1] === '"') {
        i++;
        continue;
      }
      inQuote = !inQuote;
    }
  }
  return inQuote ? where + '"' : where;
}

/** Strips a leading WHERE keyword */
export function normalizeWhere(where: string | undefined): string {
  const w = (where ?? '').trim();
  return fixQuotes(w.replace(/^where\s+/i, '').trim());
}

function fieldRef(c: FilterColumn): string {
  return c.index && c.index > 0 ? `${c.field}[${c.index}]` : c.field;
}

const NUMERIC = new Set(['integer', 'int64', 'decimal', 'recid']);

export function parseDate(value: string, dateFormat: 'dmy' | 'mdy' | 'ymd' = 'dmy'): { y: number; m: number; d: number } | undefined {
  const v = value.trim();
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(v);
  if (m) return check(+m[1], +m[2], +m[3]);
  m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})$/.exec(v);
  if (m) {
    let y = +m[3];
    if (y < 100) y += y < 50 ? 2000 : 1900;
    return dateFormat === 'mdy' ? check(y, +m[1], +m[2]) : check(y, +m[2], +m[1]);
  }
  return undefined;
  function check(y: number, mo: number, d: number) {
    if (mo < 1 || mo > 12 || d < 1 || d > 31) return undefined;
    const dt = new Date(Date.UTC(y, mo - 1, d));
    return dt.getUTCMonth() === mo - 1 ? { y, m: mo, d } : undefined;
  }
}

/** ABL literal for a value of a given type; throws FilterError when it cannot be converted */
export function ablLiteral(c: FilterColumn, raw: string, dateFormat: 'dmy' | 'mdy' | 'ymd' = 'dmy'): string {
  const v = raw.trim();
  if (v === '?') return '?';
  const type = c.type.toLowerCase();
  if (type === 'character' || type === 'longchar' || type === 'clob') {
    if (/^".*"$/.test(v) || /^'.*'$/.test(v)) return ablQuote(v.slice(1, -1));
    return ablQuote(raw);
  }
  if (NUMERIC.has(type)) {
    const n = v.replace(/\s/g, '');
    if (!/^[-+]?(\d+([.,]\d*)?|[.,]\d+)$/.test(n)) throw new FilterError(`'${raw}' is not a number`, c.field);
    if (type !== 'decimal' && /[.,]/.test(n)) throw new FilterError(`'${raw}' is not an integer`, c.field);
    return n.replace(',', '.');
  }
  if (type === 'logical') {
    const l = v.toLowerCase();
    if (['yes', 'true', 'y', '1', 'ja', 'oui', 'si'].includes(l)) return 'true';
    if (['no', 'false', 'n', '0', 'nein', 'non'].includes(l)) return 'false';
    throw new FilterError(`'${raw}' is not a logical value (yes/no)`, c.field);
  }
  if (type === 'date' || type === 'datetime' || type === 'datetime-tz') {
    const d = parseDate(v, dateFormat);
    if (!d) throw new FilterError(`'${raw}' is not a date (use yyyy-mm-dd)`, c.field);
    // DATE(m, d, y) is independent of the session -d format
    const date = `date(${d.m},${d.d},${d.y})`;
    if (type === 'date') return date;
    return type === 'datetime' ? `datetime(${date}, 0)` : `datetime-tz(${date}, 0)`;
  }
  return ablQuote(raw);
}

const OPS = ['<>', '!=', '>=', '<=', '=', '>', '<'];

/** One column filter → ABL condition (without surrounding parentheses), or undefined when empty */
export function filterCondition(f: ColumnFilter, dateFormat: 'dmy' | 'mdy' | 'ymd' = 'dmy'): string | undefined {
  let v = f.value.trim();
  if (!v) return undefined;
  const ref = fieldRef(f);
  const type = f.type.toLowerCase();
  const isChar = type === 'character' || type === 'longchar' || type === 'clob';

  const kw = /^(begins|matches|contains)\s+(.+)$/i.exec(v);
  if (kw && isChar) return `${ref} ${kw[1].toLowerCase()} ${ablLiteral(f, kw[2], dateFormat)}`;

  const range = /^(.+?)\.\.(.+)$/.exec(v);
  if (range && !isChar) return `${ref} >= ${ablLiteral(f, range[1], dateFormat)} and ${ref} <= ${ablLiteral(f, range[2], dateFormat)}`;

  for (const op of OPS) {
    if (v.startsWith(op)) {
      const rest = v.slice(op.length);
      const abl = op === '!=' ? '<>' : op;
      if (isChar && rest.trim() === '') return `${ref} ${abl} ""`;
      return `${ref} ${abl} ${ablLiteral(f, isChar ? rest.replace(/^\s/, '') : rest, dateFormat)}`;
    }
  }

  let negate = false;
  if (v.startsWith('!')) {
    negate = true;
    v = v.slice(1);
    if (!v.trim()) return undefined;
  }
  let cond: string;
  if (v.trim() === '?') cond = `${ref} = ?`;
  else if (isChar) cond = /[*]/.test(v) ? `${ref} matches ${ablLiteral(f, v)}` : `${ref} begins ${ablLiteral(f, v)}`;
  else cond = `${ref} = ${ablLiteral(f, v, dateFormat)}`;
  if (!negate) return cond;
  return isChar && !cond.endsWith('= ?') ? `not (${cond})` : cond.replace(' = ', ' <> ');
}

/** Combines the user WHERE and the column filters with AND */
export function combineWhere(userWhere: string | undefined, filters: ColumnFilter[], dateFormat: 'dmy' | 'mdy' | 'ymd' = 'dmy'): string {
  const parts: string[] = [];
  const w = normalizeWhere(userWhere);
  if (w) parts.push(w);
  for (const f of filters) {
    const c = filterCondition(f, dateFormat);
    if (c) parts.push(c);
  }
  if (parts.length <= 1) return parts[0] ?? '';
  return parts.map((p) => `(${p})`).join(' and ');
}

export interface SortSpec {
  field: string;
  desc: boolean;
}

/** Header click cycling: none → ascending → descending → none. With multi (shift-click) keeps other sorts. */
export function toggleSort(current: SortSpec[], field: string, multi: boolean): SortSpec[] {
  const existing = current.find((s) => s.field === field);
  let next: SortSpec | undefined;
  if (!existing) next = { field, desc: false };
  else if (!existing.desc) next = { field, desc: true };
  else next = undefined;
  if (!multi) return next ? [next] : [];
  const others = current.filter((s) => s.field !== field);
  if (!existing) return [...others, next!];
  return current.flatMap((s) => (s.field === field ? (next ? [next] : []) : [s]));
}

/** Text to insert in the query editor for an index: a USE-INDEX phrase */
export function useIndexPhrase(index: string): string {
  return `use-index ${index}`;
}

export interface QueryPhrases {
  where: string;
  useIndex?: string;
  /** raw BY phrase(s) typed by the user, without the leading BY, e.g. "name descending by custnum" */
  by?: string;
}

/** Positions of `keyword` outside string literals (case-insensitive, word boundaries) */
function findKeyword(text: string, keyword: string): number {
  const re = new RegExp(`(^|\\s)${keyword}(?=\\s)`, 'gi');
  let inQuote: string | undefined;
  const quoted: boolean[] = [];
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuote) {
      if (ch === inQuote) inQuote = undefined;
      quoted[i] = true;
    } else if (ch === '"' || ch === "'") {
      inQuote = ch;
      quoted[i] = true;
    } else quoted[i] = false;
  }
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    const pos = m.index + m[1].length;
    if (!quoted[pos]) return pos;
  }
  return -1;
}

/** Splits what the user typed into WHERE, USE-INDEX and BY parts (outside quotes). */
export function splitUserQuery(text: string | undefined): QueryPhrases {
  let rest = normalizeWhere(text);
  const out: QueryPhrases = { where: '' };
  const byPos = findKeyword(rest, 'by');
  if (byPos >= 0) {
    out.by = rest.slice(byPos + 2).trim();
    rest = rest.slice(0, byPos).trim();
  }
  const idxPos = findKeyword(rest, 'use-index');
  if (idxPos >= 0) {
    out.useIndex = rest.slice(idxPos + 9).trim().split(/\s+/)[0];
    rest = rest.slice(0, idxPos).trim();
  }
  if (/^by\s/i.test(rest)) rest = '';
  out.where = rest;
  return out;
}
