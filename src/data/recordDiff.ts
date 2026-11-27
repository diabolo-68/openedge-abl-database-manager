/** Helpers for "compare two records" and view titles (pure). */
import type { FieldInfo, IndexInfo } from '../schema/types';

/** Stable, readable JSON of a record in schema field order (for the diff editor) */
export function recordText(fields: FieldInfo[], values: Record<string, unknown>): string {
  const ordered: Record<string, unknown> = {};
  for (const f of [...fields].sort((a, b) => a.order - b.order)) if (f.name in values) ordered[f.name] = values[f.name];
  for (const k of Object.keys(values)) if (!(k in ordered)) ordered[k] = values[k];
  return JSON.stringify(ordered, null, 2) + '\n';
}

/** Names of the fields that differ between two records */
export function differences(a: Record<string, unknown>, b: Record<string, unknown>): string[] {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  return [...keys].filter((k) => JSON.stringify(a[k] ?? null) !== JSON.stringify(b[k] ?? null));
}

/** "3000" / "3000 | Lift Tours" — primary index values of a record (DataDigger shows them in the title) */
export function primaryKeyLabel(indexes: IndexInfo[], values: Record<string, unknown>): string {
  const primary = indexes.find((i) => i.primary) ?? indexes.find((i) => i.unique);
  if (!primary) return '';
  return primary.fields.map((f) => (values[f.name] === null || values[f.name] === undefined ? '?' : String(values[f.name]))).join(' | ');
}

/** Table referenced by the word at the cursor: "Customer", "s2k.Customer", "Customer.Name", "s2k.Customer.Name" */
export function tableFromWord(word: string, knownTables: { db: string; table: string }[]): { db: string; table: string } | undefined {
  const parts = word.split('.').filter(Boolean);
  const find = (db: string | undefined, table: string) =>
    knownTables.find((t) => t.table.toLowerCase() === table.toLowerCase() && (!db || t.db.toLowerCase() === db.toLowerCase()));
  if (parts.length >= 2) {
    const asDbTable = find(parts[0], parts[1]);
    if (asDbTable) return asDbTable;
    const asTableField = find(undefined, parts[0]);
    if (asTableField) return asTableField;
  }
  return parts.length ? find(undefined, parts[0]) : undefined;
}
