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
}

export type ToWebview =
  | InitMessage
  | { type: 'result'; columns: QueryColumn[]; rows: QueryRow[]; append: boolean; done: boolean; ms: number; query: string; total?: number }
  | { type: 'count'; count: number; ms: number }
  | { type: 'busy'; busy: boolean; what?: string }
  | { type: 'error'; message: string; field?: string }
  | { type: 'history'; history: string[] }
  | { type: 'insert'; text: string }
  | { type: 'setQuery'; where: string; run: boolean }
  | { type: 'layout'; layout: TableLayout }
  | { type: 'info'; message: string };

export type FromWebview =
  | { type: 'ready' }
  | { type: 'run'; where: string; filters: Record<string, string>; sort: SortSpec[] }
  | { type: 'more' }
  | { type: 'count' }
  | { type: 'layout'; layout: TableLayout }
  | { type: 'copy'; text: string }
  | { type: 'cancel' }
  | { type: 'action'; action: string; rowids: string[]; column?: string };
