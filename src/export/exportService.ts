import * as fs from 'node:fs';
import * as path from 'node:path';
import type { NextResult, OpenQueryResult, QueryColumn, QueryRow } from '../query/types';
import type { FieldInfo } from '../schema/types';
import { InputError, parseInput } from '../data/editLogic';
import { ExportFormat, textExporter } from './formats';
import { ColumnMapping, mapColumns, parseImportText } from './importParse';
import { buildXlsx } from './xlsx';

export interface Requester {
  request<T = unknown>(method: string, params?: Record<string, unknown>, opts?: { timeoutSeconds?: number }): Promise<T>;
}

export interface QuerySpec {
  db: string;
  table: string;
  where?: string;
  useIndex?: string;
  by?: string;
  sort?: { field: string; desc: boolean }[];
}

export interface ExportOptions {
  rowids?: string[];
  maxRows?: number;
  batchSize?: number;
  delimiter?: string;
  formats?: Record<string, string>;
  onProgress?: (records: number) => void;
  isCancelled?: () => boolean;
  timeoutSeconds?: number;
}

export interface ExportResult {
  file: string;
  records: number;
  truncated: boolean;
  cancelled: boolean;
}

/** Fetches the rows of a query (or of a list of rowids) batch by batch */
export async function* fetchRows(req: Requester, q: QuerySpec, opts: ExportOptions): AsyncGenerator<{ columns: QueryColumn[]; rows: QueryRow[] }> {
  const batch = opts.batchSize ?? 1000;
  if (opts.rowids) {
    let columns: QueryColumn[] | undefined;
    for (let i = 0; i < opts.rowids.length; i += batch) {
      if (!columns) {
        const r = await req.request<OpenQueryResult>('query.open', { db: q.db, table: q.table, where: 'false', batchSize: 1 });
        columns = r.columns;
      }
      const r = await req.request<{ rows: QueryRow[] }>('query.getRows', { db: q.db, table: q.table, rowids: opts.rowids.slice(i, i + batch), formats: opts.formats });
      yield { columns, rows: r.rows };
    }
    return;
  }
  const first = await req.request<OpenQueryResult>(
    'query.open',
    { db: q.db, table: q.table, where: q.where ?? '', useIndex: q.useIndex, by: q.by, sort: q.sort ?? [], formats: opts.formats, batchSize: batch },
    { timeoutSeconds: opts.timeoutSeconds },
  );
  yield { columns: first.columns, rows: first.rows };
  let done = first.done;
  let total = first.rows.length;
  try {
    while (!done) {
      if (opts.isCancelled?.() || (opts.maxRows && total >= opts.maxRows)) break;
      const n = await req.request<NextResult>('query.next', { queryId: first.queryId, batchSize: batch }, { timeoutSeconds: opts.timeoutSeconds });
      total += n.rows.length;
      done = n.done;
      yield { columns: first.columns, rows: n.rows };
    }
  } finally {
    if (!done) await req.request('query.close', { queryId: first.queryId }).catch(() => undefined);
  }
}

export async function exportData(req: Requester, q: QuerySpec, format: ExportFormat, file: string, opts: ExportOptions = {}): Promise<ExportResult> {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  if (format === 'd') {
    const r = await req.request<{ records: number }>(
      'dump.dumpData',
      { db: q.db, table: q.table, where: q.where ?? '', useIndex: q.useIndex, by: q.by, rowids: opts.rowids, file },
      { timeoutSeconds: opts.timeoutSeconds },
    );
    return { file, records: r.records, truncated: false, cancelled: false };
  }
  const max = opts.maxRows ?? 0;
  let count = 0;
  let truncated = false;
  let cancelled = false;
  if (format === 'xlsx') {
    let columns: QueryColumn[] = [];
    const all: QueryRow[] = [];
    for await (const b of fetchRows(req, q, opts)) {
      columns = b.columns;
      all.push(...b.rows);
      opts.onProgress?.(all.length);
      if (opts.isCancelled?.()) {
        cancelled = true;
        break;
      }
    }
    if (max && all.length > max) {
      all.length = max;
      truncated = true;
    }
    fs.writeFileSync(file, buildXlsx(q.table, columns, all));
    return { file, records: all.length, truncated, cancelled };
  }
  const out = fs.createWriteStream(file, { encoding: 'utf8' });
  const write = (s: string) => new Promise<void>((res, rej) => (s ? out.write(s, (e) => (e ? rej(e) : res())) : res()));
  try {
    let exporter: ReturnType<typeof textExporter> | undefined;
    for await (const b of fetchRows(req, q, opts)) {
      if (!exporter) {
        exporter = textExporter(format, { db: q.db, table: q.table, columns: b.columns, delimiter: opts.delimiter });
        await write(exporter.begin());
      }
      let rows = b.rows;
      if (max && count + rows.length > max) {
        rows = rows.slice(0, max - count);
        truncated = true;
      }
      await write(exporter.rows(rows));
      count += rows.length;
      opts.onProgress?.(count);
      if (truncated) break;
      if (opts.isCancelled?.()) {
        cancelled = true;
        break;
      }
    }
    if (exporter) await write(exporter.end());
  } finally {
    await new Promise<void>((res) => out.end(() => res()));
  }
  return { file, records: count, truncated, cancelled };
}

// ------------------------------------------------------------------ import

export interface ImportProblem {
  /** 1-based record number (CSV/JSON) or line (.d) */
  record: number;
  message: string;
}

export interface ImportReport {
  file: string;
  records: number;
  loaded: number;
  problems: ImportProblem[];
  unmatched: string[];
  mapped: string[];
  dryRun: boolean;
  rowids: string[];
}

export interface PreparedImport {
  kind: 'csv' | 'json' | 'd';
  mapping?: ColumnMapping;
  /** typed values per record (csv / json) */
  records: { values: Record<string, unknown> }[];
  /** conversion errors found before sending anything */
  problems: ImportProblem[];
}

export function importKind(file: string): 'csv' | 'json' | 'd' {
  const ext = path.extname(file).toLowerCase();
  if (ext === '.d') return 'd';
  if (ext === '.json') return 'json';
  if (ext === '.csv' || ext === '.txt' || ext === '.tsv') return 'csv';
  throw new Error(`Unsupported file type ${ext} (use .csv, .json or .d)`);
}

/** Reads a CSV / JSON file and converts it to typed record values */
export function prepareImport(file: string, fields: FieldInfo[], delimiter?: string): PreparedImport {
  const kind = importKind(file);
  if (kind === 'd') return { kind, records: [], problems: [] };
  const parsed = parseImportText(fs.readFileSync(file, 'utf8'), kind, delimiter);
  const mapping = mapColumns(parsed.headers, fields);
  const records: { values: Record<string, unknown> }[] = [];
  const problems: ImportProblem[] = [];
  parsed.records.forEach((src, i) => {
    const values: Record<string, unknown> = {};
    try {
      for (const m of mapping.mapped) {
        const raw = src[m.source];
        if (raw === undefined) continue;
        if (Array.isArray(raw)) {
          values[m.key] = raw.map((x) => (typeof x === 'string' ? parseInput(m.field.type, x, m.key) : x));
        } else if (typeof raw === 'string') {
          values[m.key] = parseInput(m.field.type, raw, m.key);
        } else values[m.key] = raw;
      }
      records.push({ values });
    } catch (e) {
      problems.push({ record: i + 1, message: e instanceof InputError ? e.message : String(e) });
      records.push({ values: {} });
    }
  });
  return { kind, mapping, records, problems };
}

export interface ImportOptions {
  dryRun: boolean;
  disableTriggers: boolean;
  chunkSize?: number;
  onProgress?: (done: number) => void;
  timeoutSeconds?: number;
}

export async function importData(req: Requester, db: string, table: string, file: string, prepared: PreparedImport, opts: ImportOptions): Promise<ImportReport> {
  const report: ImportReport = {
    file,
    records: prepared.records.length,
    loaded: 0,
    problems: [...prepared.problems],
    unmatched: prepared.mapping?.unmatched ?? [],
    mapped: prepared.mapping?.mapped.map((m) => m.key) ?? [],
    dryRun: opts.dryRun,
    rowids: [],
  };
  if (prepared.kind === 'd') {
    const r = await req.request<{ loaded: number; errors: { line: number; message: string }[] }>(
      'dump.loadData',
      { db, table, file, dryRun: opts.dryRun, disableTriggers: opts.disableTriggers, stopAfterErrors: 100 },
      { timeoutSeconds: opts.timeoutSeconds },
    );
    report.loaded = r.loaded;
    report.records = r.loaded + r.errors.length;
    report.problems.push(...r.errors.map((e) => ({ record: e.line, message: e.message })));
    return report;
  }
  const bad = new Set(prepared.problems.map((p) => p.record));
  const chunk = opts.chunkSize ?? 500;
  for (let i = 0; i < prepared.records.length; i += chunk) {
    const slice = prepared.records.slice(i, i + chunk).map((r, k) => ({ r, n: i + k + 1 })).filter((x) => !bad.has(x.n));
    if (!slice.length) continue;
    const r = await req.request<{ created: number; errors: { index: number; message: string }[]; rowids: string[] }>(
      'dump.saveMany',
      { db, table, records: slice.map((x) => x.r), dryRun: opts.dryRun, disableTriggers: opts.disableTriggers },
      { timeoutSeconds: opts.timeoutSeconds },
    );
    report.loaded += r.created;
    report.rowids.push(...r.rowids);
    report.problems.push(...r.errors.map((e) => ({ record: slice[e.index - 1].n, message: e.message })));
    opts.onProgress?.(Math.min(prepared.records.length, i + chunk));
  }
  report.problems.sort((a, b) => a.record - b.record);
  return report;
}

/** Markdown report of an import (shown in an untitled document) */
export function importReportMarkdown(db: string, table: string, r: ImportReport): string {
  const lines = [
    `# ${r.dryRun ? 'Import check' : 'Import'} — ${db}.${table}`,
    '',
    `- File: \`${r.file}\``,
    `- Records in file: ${r.records}`,
    `- ${r.dryRun ? 'Would be loaded' : 'Loaded'}: ${r.loaded}`,
    `- Problems: ${r.problems.length}`,
  ];
  if (r.mapped.length) lines.push(`- Mapped columns: ${r.mapped.join(', ')}`);
  if (r.unmatched.length) lines.push(`- Ignored columns (no matching field): ${r.unmatched.join(', ')}`);
  if (r.problems.length) {
    lines.push('', '| Record / line | Problem |', '|---:|---|');
    for (const p of r.problems.slice(0, 1000)) lines.push(`| ${p.record} | ${p.message.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ')} |`);
    if (r.problems.length > 1000) lines.push('', `… and ${r.problems.length - 1000} more`);
  }
  return lines.join('\n') + '\n';
}
