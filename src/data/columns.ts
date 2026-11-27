import type { ColumnFilter } from '../query/queryBuilder';
import type { QueryColumn } from '../query/types';
import type { FieldInfo } from '../schema/types';

/** Columns derived from the schema before the first result arrives (extents expanded) */
export function columnsFromFields(fields: FieldInfo[]): QueryColumn[] {
  return fields.flatMap((f) =>
    f.extent > 0
      ? Array.from({ length: f.extent }, (_, i) => ({ key: `${f.name}[${i + 1}]`, field: f.name, index: i + 1, type: f.type, format: f.format, label: f.columnLabel || f.label }))
      : [{ key: f.name, field: f.name, index: 0, type: f.type, format: f.format, label: f.columnLabel || f.label }],
  );
}

export function toColumnFilters(filters: Record<string, string>, columns: QueryColumn[]): ColumnFilter[] {
  const out: ColumnFilter[] = [];
  for (const [key, value] of Object.entries(filters)) {
    if (!value?.trim()) continue;
    const col = columns.find((c) => c.key === key);
    if (col) out.push({ field: col.field, index: col.index, type: col.type, value });
  }
  return out;
}
