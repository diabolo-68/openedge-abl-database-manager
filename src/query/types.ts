export interface QueryColumn {
  /** Unique key: field name, or field[n] for extent elements */
  key: string;
  field: string;
  /** extent element (1-based), 0 when not an extent */
  index: number;
  type: string;
  format: string;
  label: string;
}

export interface QueryRow {
  /** ROWID */
  r: string;
  /** RECID */
  i: number;
  /** raw values in column order (dates as ISO strings, LOBs null) */
  v: unknown[];
  /** display values in column order */
  d: string[];
}

export interface OpenQueryResult {
  queryId: number;
  query: string;
  columns: QueryColumn[];
  rows: QueryRow[];
  done: boolean;
  ms: number;
}

export interface NextResult {
  rows: QueryRow[];
  done: boolean;
  ms: number;
}

export interface RecordValues {
  rowid: string;
  recid: number;
  values: Record<string, unknown>;
}
