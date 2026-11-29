/**
 * Streaming exporters for query rows. Each exporter returns text chunks: header, one chunk per
 * batch of rows, footer — so big tables can be written to a file incrementally.
 */
import type { QueryColumn, QueryRow } from '../query/types';

export type ExportFormat = 'csv' | 'json' | 'xml' | 'html' | 'abl' | 'xlsx' | 'd';

export const FORMAT_INFO: Record<ExportFormat, { label: string; ext: string; description: string }> = {
  csv: { label: 'CSV', ext: 'csv', description: 'Comma separated values with field names as header' },
  xlsx: { label: 'Excel', ext: 'xlsx', description: 'Excel workbook with an auto filter' },
  json: { label: 'JSON', ext: 'json', description: 'Array of records (extents as arrays)' },
  xml: { label: 'XML', ext: 'xml', description: 'One element per record' },
  html: { label: 'HTML', ext: 'html', description: 'HTML table' },
  abl: { label: 'ABL program', ext: 'p', description: 'CREATE / ASSIGN statements that recreate the records' },
  d: { label: 'Progress dump (.d)', ext: 'd', description: 'EXPORT format, loadable with the Data Administration tool' },
};

export interface ExportContext {
  db: string;
  table: string;
  columns: QueryColumn[];
  /** CSV delimiter */
  delimiter?: string;
}

export interface TextExporter {
  begin(): string;
  rows(rows: QueryRow[]): string;
  end(): string;
}

/** Field (not element) groups: extent columns are folded together */
export interface FieldGroup {
  field: string;
  type: string;
  /** column indexes (one, or one per extent element) */
  indexes: number[];
  extent: boolean;
}

export function fieldGroups(columns: QueryColumn[]): FieldGroup[] {
  const map = new Map<string, FieldGroup>();
  columns.forEach((c, i) => {
    let g = map.get(c.field);
    if (!g) {
      g = { field: c.field, type: c.type, indexes: [], extent: c.index > 0 };
      map.set(c.field, g);
    }
    g.indexes.push(i);
  });
  return [...map.values()];
}

export function xmlEscape(s: string): string {
  return s.replace(/[<>&"']/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' })[c]!).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '');
}

export function xmlName(s: string): string {
  const n = s.replace(/[^A-Za-z0-9_.-]/g, '_');
  return /^[A-Za-z_]/.test(n) ? n : `_${n}`;
}

function csvCell(v: unknown, delim: string): string {
  if (v === null || v === undefined) return '';
  const s = typeof v === 'boolean' ? (v ? 'yes' : 'no') : String(v);
  return s.includes(delim) || /["\r\n]/.test(s) || /^\s|\s$/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

export function csvExporter(ctx: ExportContext): TextExporter {
  const d = ctx.delimiter ?? ',';
  return {
    begin: () => ctx.columns.map((c) => csvCell(c.key, d)).join(d) + '\r\n',
    rows: (rows) => rows.map((r) => r.v.map((v) => csvCell(v, d)).join(d) + '\r\n').join(''),
    end: () => '',
  };
}

export function recordObject(groups: FieldGroup[], row: QueryRow): Record<string, unknown> {
  const o: Record<string, unknown> = {};
  for (const g of groups) o[g.field] = g.extent ? g.indexes.map((i) => row.v[i] ?? null) : (row.v[g.indexes[0]] ?? null);
  return o;
}

export function jsonExporter(ctx: ExportContext): TextExporter {
  const groups = fieldGroups(ctx.columns);
  let first = true;
  return {
    begin: () => '[\n',
    rows: (rows) =>
      rows
        .map((r) => {
          const s = (first ? '  ' : ',\n  ') + JSON.stringify(recordObject(groups, r));
          first = false;
          return s;
        })
        .join(''),
    end: () => (first ? ']\n' : '\n]\n'),
  };
}

export function xmlExporter(ctx: ExportContext): TextExporter {
  const groups = fieldGroups(ctx.columns);
  const t = xmlName(ctx.table);
  const val = (v: unknown) => (v === null || v === undefined ? '' : xmlEscape(typeof v === 'boolean' ? (v ? 'true' : 'false') : String(v)));
  return {
    begin: () => `<?xml version="1.0" encoding="UTF-8"?>\n<${t}List database="${xmlEscape(ctx.db)}" table="${xmlEscape(ctx.table)}">\n`,
    rows: (rows) =>
      rows
        .map((r) => {
          const fields = groups
            .map((g) =>
              g.extent
                ? g.indexes.map((i, k) => `    <${xmlName(g.field)} extent="${k + 1}"${r.v[i] === null ? ' unknown="true"' : ''}>${val(r.v[i])}</${xmlName(g.field)}>`).join('\n')
                : `    <${xmlName(g.field)}${r.v[g.indexes[0]] === null ? ' unknown="true"' : ''}>${val(r.v[g.indexes[0]])}</${xmlName(g.field)}>`,
            )
            .join('\n');
          return `  <${t}>\n${fields}\n  </${t}>\n`;
        })
        .join(''),
    end: () => `</${t}List>\n`,
  };
}

export function htmlExporter(ctx: ExportContext): TextExporter {
  const esc = (v: unknown) => (v === null || v === undefined ? '?' : xmlEscape(typeof v === 'boolean' ? (v ? 'yes' : 'no') : String(v)));
  const num = (c: QueryColumn) => ['integer', 'int64', 'decimal'].includes(c.type);
  return {
    begin: () =>
      `<!DOCTYPE html>\n<html><head><meta charset="utf-8"><title>${xmlEscape(ctx.db)}.${xmlEscape(ctx.table)}</title>\n` +
      `<style>body{font-family:sans-serif}table{border-collapse:collapse}th,td{border:1px solid #bbb;padding:2px 6px}th{background:#eee;position:sticky;top:0}td.n{text-align:right}</style>\n` +
      `</head><body>\n<h1>${xmlEscape(ctx.db)}.${xmlEscape(ctx.table)}</h1>\n<table>\n<thead><tr>${ctx.columns.map((c) => `<th>${xmlEscape(c.key)}</th>`).join('')}</tr></thead>\n<tbody>\n`,
    rows: (rows) => rows.map((r) => `<tr>${r.v.map((v, i) => `<td${num(ctx.columns[i]) ? ' class="n"' : ''}>${esc(v)}</td>`).join('')}</tr>\n`).join(''),
    end: () => '</tbody>\n</table>\n</body></html>\n',
  };
}

/** ABL literal of a raw JSON value for a field type */
export function ablValue(type: string, v: unknown): string {
  if (v === null || v === undefined) return '?';
  const t = type.toLowerCase();
  if (t === 'logical') return v ? 'true' : 'false';
  if (t === 'integer' || t === 'int64' || t === 'decimal') return String(v);
  if (t === 'date') {
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(v));
    return m ? `date(${+m[2]}, ${+m[3]}, ${+m[1]})` : '?';
  }
  if (t === 'datetime' || t === 'datetime-tz') return `${t}("${String(v)}")`;
  return '"' + String(v).replace(/~/g, '~~').replace(/"/g, '~"').replace(/\n/g, '~n').replace(/\r/g, '~r').replace(/\{/g, '~{') + '"';
}

export function ablExporter(ctx: ExportContext): TextExporter {
  const t = `${ctx.db}.${ctx.table}`;
  const cols = ctx.columns.filter((c) => !['blob', 'clob', 'raw'].includes(c.type.toLowerCase()));
  const idx = cols.map((c) => ctx.columns.indexOf(c));
  return {
    begin: () => `/* Generated by OpenEdge ABL - Database Manager: records of ${t} */\ndo transaction:\n`,
    rows: (rows) =>
      rows
        .map((r) => {
          const assigns = cols.map((c, k) => `    ${t}.${c.key} = ${ablValue(c.type, r.v[idx[k]])}`).join('\n');
          return `  create ${t}.\n  assign\n${assigns}.\n`;
        })
        .join(''),
    end: () => 'end.\n',
  };
}

export function textExporter(format: ExportFormat, ctx: ExportContext): TextExporter {
  switch (format) {
    case 'csv':
      return csvExporter(ctx);
    case 'json':
      return jsonExporter(ctx);
    case 'xml':
      return xmlExporter(ctx);
    case 'html':
      return htmlExporter(ctx);
    case 'abl':
      return ablExporter(ctx);
    default:
      throw new Error(`${format} is not a text format`);
  }
}
