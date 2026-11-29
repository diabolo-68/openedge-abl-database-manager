/** Names and contents of stored SQL query files. Pure (unit tested). */
import type { SqlHistoryEntry } from './sqlHistory';

const RESERVED = /^(con|prn|aux|nul|com\d|lpt\d)$/i;

/** A file or folder name typed by the user, safe on Windows and Unix; undefined when nothing is left */
export function safeName(name: string): string | undefined {
  const n = name
    .trim()
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '-')
    .replace(/[. ]+$/, '');
  if (!n || n === '.' || n === '..' || RESERVED.test(n.replace(/\..*$/, ''))) return undefined;
  return n;
}

/** File name of a query: the safe name with .sql */
export function queryFileName(name: string): string | undefined {
  const n = safeName(name.replace(/\.sql$/i, ''));
  return n ? `${n}.sql` : undefined;
}

/** name, name (2), name (3)… not in `taken` (case-insensitive, for Windows) */
export function uniqueName(base: string, taken: Iterable<string>, ext = ''): string {
  const used = new Set([...taken].map((t) => t.toLowerCase()));
  if (!used.has(`${base}${ext}`.toLowerCase())) return `${base}${ext}`;
  for (let i = 2; ; i++) if (!used.has(`${base} (${i})${ext}`.toLowerCase())) return `${base} (${i})${ext}`;
}

/** Content of a query saved from the history: bound to its database by a -- @db line */
export function queryFromHistory(e: Pick<SqlHistoryEntry, 'sql' | 'db' | 'project'>, withProject: boolean): string {
  const sql = e.sql.replace(/^\s*--\s*@db\s+\S+\s*\n/i, '');
  return `-- @db ${withProject ? `${e.project}/` : ''}${e.db}\n${sql.trimEnd()}${/;\s*$/.test(sql) ? '' : ';'}\n`;
}

/** "2026-11-29 10:00" (local time) */
export function shortTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

/** One line of a statement for a label */
export function oneLine(sql: string, max = 80): string {
  const s = sql
    .replace(/--[^\n]*\n?/g, ' ')
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}
