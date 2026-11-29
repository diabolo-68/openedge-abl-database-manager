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

/** Kinds of tables shown in the tree (ablDbManager.tables.types) */
export type TableType = 'user' | 'hidden' | 'metaschema' | 'vst' | 'sql';

export const TABLE_TYPES: { type: TableType; label: string; detail: string }[] = [
  { type: 'user', label: 'User tables', detail: 'tables of the application' },
  { type: 'hidden', label: 'Hidden tables', detail: 'user tables flagged hidden' },
  { type: 'metaschema', label: 'Metaschema', detail: '_File, _Field, _Index, _User, …' },
  { type: 'vst', label: 'Virtual system tables (VST)', detail: '_Connect, _Lock, _ActSummary, …' },
  { type: 'sql', label: 'SQL catalog', detail: 'SYSPROGRESS.SYSTABLES, … (schema only: ABL cannot read them)' },
];

export function tableType(t: TableInfo): TableType {
  if (t.vst || t.number <= -16385) return 'vst';
  if (t.number < 0) return 'metaschema';
  if ((t.owner && t.owner.toUpperCase() !== 'PUB') || t.number >= 32768) return 'sql';
  return t.hidden ? 'hidden' : 'user';
}

/** Types from ablDbManager.tables.types, plus the older showHidden / showSystem settings */
export function effectiveTableTypes(types: readonly string[] | undefined, showHidden = false, showSystem = false): TableType[] {
  const known = new Set(TABLE_TYPES.map((t) => t.type));
  const set = new Set<TableType>((types ?? ['user']).filter((t): t is TableType => known.has(t as TableType)));
  if (showHidden) set.add('hidden');
  if (showSystem) {
    set.add('metaschema');
    set.add('vst');
  }
  return TABLE_TYPES.map((t) => t.type).filter((t) => set.has(t));
}

/** true when the backend must also list metaschema / VST / SQL catalog tables */
export function needsSystemTables(types: readonly TableType[]): boolean {
  return types.some((t) => t === 'metaschema' || t === 'vst' || t === 'sql');
}

export interface TableFilterOptions {
  /** table types to show (takes precedence over showHidden / showSystem) */
  types?: readonly TableType[];
  showHidden?: boolean;
  showSystem?: boolean;
  /** field names per table, needed for field: terms */
  fieldsByTable?: Record<string, string[]>;
}

export function matchesTable(table: TableInfo, terms: TableFilterTerm[], opts: TableFilterOptions = {}): boolean {
  if (opts.types) {
    if (!opts.types.includes(tableType(table))) return false;
  } else {
    if (table.system && !opts.showSystem) return false;
    if (table.hidden && !opts.showHidden && !table.system) return false;
  }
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

/** Fields matching a field filter (name or label; same syntax as the table filter, without field:) */
export function filterFields<F extends { name: string; label?: string }>(fields: F[], filterText: string | undefined): F[] {
  const terms = parseTableFilter(filterText);
  if (!terms.length) return fields;
  return fields.filter((f) => terms.some((t) => t.regex.test(f.name) || (t.kind === 'table' && !!f.label && t.regex.test(f.label))));
}

/** The field: terms of a table filter, as a field filter ("field:cust, ord" → "cust") */
export function fieldTermsOf(filterText: string | undefined): string {
  return parseTableFilter(filterText)
    .filter((t) => t.kind === 'field')
    .map((t) => t.pattern)
    .join(', ');
}

export function needsFieldNames(filterText: string | undefined): boolean {
  return parseTableFilter(filterText).some((t) => t.kind === 'field');
}
