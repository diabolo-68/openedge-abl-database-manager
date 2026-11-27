import type { TableInfo } from './types';

/**
 * Table filter syntax (DataDigger style):
 *   cust            tables whose name contains "cust"
 *   cust*,ord?r     comma separated list; with * or ? the whole name must match the pattern
 *   field:custnum   tables having a field matching the term (also "f:")
 * Terms are OR-ed, matching is case-insensitive.
 */
export interface TableFilterTerm {
  kind: 'table' | 'field';
  pattern: string;
  regex: RegExp;
}

export function wildcardToRegex(pattern: string, anchored: boolean): RegExp {
  const esc = pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.');
  return new RegExp(anchored ? `^${esc}$` : esc, 'i');
}

export function parseTableFilter(text: string | undefined): TableFilterTerm[] {
  if (!text) return [];
  return text
    .split(/[,;]/)
    .map((t) => t.trim())
    .filter(Boolean)
    .map((t) => {
      const m = /^(field|f):(.*)$/i.exec(t);
      const kind: TableFilterTerm['kind'] = m ? 'field' : 'table';
      const pattern = (m ? m[2] : t).trim();
      const hasWildcard = /[*?]/.test(pattern);
      return { kind, pattern, regex: wildcardToRegex(pattern, hasWildcard) };
    })
    .filter((t) => t.pattern.length > 0);
}

export interface TableFilterOptions {
  showHidden?: boolean;
  showSystem?: boolean;
  /** field names per table, needed for field: terms */
  fieldsByTable?: Record<string, string[]>;
}

export function matchesTable(table: TableInfo, terms: TableFilterTerm[], opts: TableFilterOptions = {}): boolean {
  if (table.system && !opts.showSystem) return false;
  if (table.hidden && !opts.showHidden && !table.system) return false;
  if (!terms.length) return true;
  return terms.some((t) => {
    if (t.kind === 'table') return t.regex.test(table.name);
    const fields = opts.fieldsByTable?.[table.name] ?? [];
    return fields.some((f) => t.regex.test(f));
  });
}

/** Filters and orders tables: exact name matches first, then alphabetical. */
export function filterTables(tables: TableInfo[], filterText: string | undefined, opts: TableFilterOptions = {}): TableInfo[] {
  const terms = parseTableFilter(filterText);
  const exact = new Set(terms.filter((t) => t.kind === 'table').map((t) => t.pattern.toLowerCase()));
  return tables
    .filter((t) => matchesTable(t, terms, opts))
    .sort((a, b) => {
      const ea = exact.has(a.name.toLowerCase()) ? 0 : 1;
      const eb = exact.has(b.name.toLowerCase()) ? 0 : 1;
      return ea - eb || a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });
    });
}

export function needsFieldNames(filterText: string | undefined): boolean {
  return parseTableFilter(filterText).some((t) => t.kind === 'field');
}
