/** Panel title template (DataDigger SetWindowTitle): <TABLE> <DB> <PROJECT> <PROFILE> <LABEL> */
export function panelTitle(template: string, v: { table: string; db: string; project?: string; profile?: string; label?: string }): string {
  const tags: Record<string, string> = { TABLE: v.table, DB: v.db, PROJECT: v.project ?? '', PROFILE: v.profile ?? '', LABEL: v.label || v.table };
  const t = (template || '<TABLE> · <DB>').replace(/<([A-Z]+)>/gi, (m, tag: string) => tags[tag.toUpperCase()] ?? m).trim();
  return t || v.table;
}

/** Accent colour of a database from ablDbManager.databaseColors (case-insensitive keys, CSS colours only) */
export function databaseColor(colors: Record<string, string> | undefined, db: string): string | undefined {
  if (!colors) return undefined;
  const hit = Object.entries(colors).find(([k]) => k.toLowerCase() === db.toLowerCase())?.[1];
  return hit && /^(#[0-9a-f]{3,8}|[a-z]+|rgba?\([\d\s.,%]+\)|hsla?\([\d\s.,%deg]+\))$/i.test(hit.trim()) ? hit.trim() : undefined;
}

export interface ColumnHint {
  show?: boolean;
  filter?: string;
  format?: string;
}

/** Applies CustomShowField / GetFilterValue hints: hidden fields only when the user has no saved layout */
export function applyHints(
  hints: Record<string, ColumnHint>,
  layout: { hidden: string[]; order: string[] },
  hasSavedLayout: boolean,
): { hidden: string[]; filters: Record<string, string> } {
  const hidden = new Set(layout.hidden);
  const filters: Record<string, string> = {};
  for (const [field, h] of Object.entries(hints)) {
    if (h.show === false && !hasSavedLayout) hidden.add(field);
    if (h.filter) filters[field] = h.filter;
  }
  return { hidden: [...hidden], filters };
}
