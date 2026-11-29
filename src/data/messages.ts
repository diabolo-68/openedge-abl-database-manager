/** Messages between the table webview and the extension. Shared by both sides (bundled twice). */
import type { SortSpec } from '../query/queryBuilder';
import type { QueryColumn, QueryRow } from '../query/types';
import type { FieldInfo, IndexInfo } from '../schema/types';

export interface TableLayout {
  /** hidden column keys */
  hidden: string[];
  /** column key order (keys not listed keep schema order, after the listed ones) */
  order: string[];
  /** display format overrides per field */
  formats: Record<string, string>;
  /** column widths in px */
  widths: Record<string, number>;
}

export const EMPTY_LAYOUT: TableLayout = { hidden: [], order: [], formats: {}, widths: {} };

export interface InitMessage {
  type: 'init';
  db: string;
  table: string;
  title: string;
  fields: FieldInfo[];
  indexes: IndexInfo[];
  layout: TableLayout;
  history: string[];
  where: string;
  readOnly: boolean;
  batchSize: number;
  autoRun: boolean;
  inlineEdit: boolean;
  /** initial column filters (GetFilterValue hook) */
  filters?: Record<string, string>;
  /** accent colour of the database (ablDbManager.databaseColors) */
  accent?: string;
  /** filter as you type: delay in ms after the last key (0 / undefined = only on Enter) */
  filterDelay?: number;
  /** name of the view the layout comes from */
  view?: string;
}

export type ToWebview =
  | InitMessage
  | { type: 'result'; columns: QueryColumn[]; rows: QueryRow[]; append: boolean; done: boolean; ms: number; query: string; total?: number }
  | { type: 'count'; count: number; ms: number }
  | { type: 'busy'; busy: boolean; what?: string }
  | { type: 'error'; message: string; field?: string }
  | { type: 'history'; history: string[] }
  | { type: 'insert'; text: string }
  | { type: 'setQuery'; where: string; run: boolean; filters?: Record<string, string>; sort?: SortSpec[] }
  | { type: 'layout'; layout: TableLayout; view?: string }
  | { type: 'info'; message: string }
  | { type: 'rowsChanged'; updated: QueryRow[]; added: QueryRow[]; removed: string[] };

export type FromWebview =
  | { type: 'ready' }
  | { type: 'run'; where: string; filters: Record<string, string>; sort: SortSpec[] }
  | { type: 'more' }
  | { type: 'count' }
  | { type: 'layout'; layout: TableLayout }
  | { type: 'copy'; text: string }
  | { type: 'cancel' }
  | { type: 'action'; action: RowAction; rowids: string[]; column?: string }
  | { type: 'inlineEdit'; rowid: string; key: string; value: string; original: unknown };

export const ROW_ACTIONS = ['edit', 'add', 'clone', 'delete', 'view', 'export', 'import', 'compare', 'queries', 'favourite', 'generate', 'views'] as const;
export type RowAction = (typeof ROW_ACTIONS)[number];

export function isRowAction(a: unknown): a is RowAction {
  return typeof a === 'string' && (ROW_ACTIONS as readonly string[]).includes(a);
}

/** A list of rowids from a webview message (anything else becomes an empty list) */
export function rowidList(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
}

export type EditorMode = 'edit' | 'create' | 'clone' | 'view';

export interface EditorRecord {
  rowid: string;
  values: Record<string, unknown>;
}

export interface EditorInit {
  type: 'editorInit';
  mode: EditorMode;
  db: string;
  table: string;
  title: string;
  fields: FieldInfo[];
  records: EditorRecord[];
  readOnly: boolean;
  disableTriggers: boolean;
}

export type ToEditor = EditorInit | { type: 'error'; message: string; field?: string } | { type: 'busy'; busy: boolean } | { type: 'saved'; message: string };

export type FromEditor =
  | { type: 'ready' }
  | { type: 'save'; changes: Record<string, unknown>; disableTriggers: boolean }
  | { type: 'cancel' }
  | { type: 'copy'; text: string }
  | { type: 'openLob'; field: string };
