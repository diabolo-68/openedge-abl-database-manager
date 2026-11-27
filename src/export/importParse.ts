/**
 * Parsing of CSV / JSON files for loading, and mapping of their columns to table fields.
 */
import type { FieldInfo } from '../schema/types';

/** RFC 4180 CSV with configurable delimiter (auto-detected from the header when not given) */
export function parseCsv(text: string, delimiter?: string): string[][] {
  const src = text.replace(/^﻿/, '');
  const firstLine = src.split(/\r?\n/, 1)[0] ?? '';
  const d = delimiter ?? ([';', '\t', ','].map((c) => [c, firstLine.split(c).length] as const).sort((a, b) => b[1] - a[1])[0][0]);
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (quoted) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
          cell += '"';
          i++;
        } else quoted = false;
      } else cell += ch;
    } else if (ch === '"' && cell === '') quoted = true;
    else if (ch === d) {
      row.push(cell);
      cell = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && src[i + 1] === '\n') i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else cell += ch;
  }
  if (cell !== '' || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows.filter((r) => !(r.length === 1 && r[0] === ''));
}

export interface ColumnMapping {
  /** source column → target key (field or field[n]) */
  mapped: { source: string; key: string; field: FieldInfo }[];
  unmatched: string[];
}

/** Maps header names to fields (case-insensitive, also field[n] for extents and labels) */
export function mapColumns(headers: string[], fields: FieldInfo[]): ColumnMapping {
  const byName = new Map(fields.map((f) => [f.name.toLowerCase(), f]));
  const byLabel = new Map(fields.filter((f) => f.label).map((f) => [f.label.toLowerCase(), f]));
  const out: ColumnMapping = { mapped: [], unmatched: [] };
  for (const h of headers) {
    const name = h.trim();
    const m = /^(.+?)\[(\d+)\]$/.exec(name);
    const f = byName.get((m ? m[1] : name).toLowerCase()) ?? (!m ? byLabel.get(name.toLowerCase()) : undefined);
    if (!f || ['blob', 'clob', 'raw'].includes(f.type.toLowerCase())) {
      out.unmatched.push(h);
      continue;
    }
    if (m && (f.extent === 0 || Number(m[2]) > f.extent)) {
      out.unmatched.push(h);
      continue;
    }
    out.mapped.push({ source: h, key: m ? `${f.name}[${m[2]}]` : f.name, field: f });
  }
  return out;
}

export interface ParsedImport {
  headers: string[];
  /** one object per record: source column → raw value (string for CSV, JSON value for JSON) */
  records: Record<string, unknown>[];
}

export function parseImportText(text: string, kind: 'csv' | 'json', delimiter?: string): ParsedImport {
  if (kind === 'json') {
    const data = JSON.parse(text.replace(/^﻿/, ''));
    const list: unknown[] = Array.isArray(data) ? data : Array.isArray(data?.records) ? data.records : [data];
    const records = list.filter((r): r is Record<string, unknown> => !!r && typeof r === 'object' && !Array.isArray(r));
    const headers = [...new Set(records.flatMap((r) => Object.keys(r)))];
    return { headers, records };
  }
  const rows = parseCsv(text, delimiter);
  const headers = rows[0] ?? [];
  return { headers, records: rows.slice(1).map((r) => Object.fromEntries(headers.map((h, i) => [h, r[i] ?? '']))) };
}
