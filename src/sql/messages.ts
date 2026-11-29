import type { SqlResult, SqlValue } from './sqlEngine';

export interface SqlConnectionState {
  db: string;
  user: string;
  url: string;
  readOnly: boolean;
  autoCommit: boolean;
  inTransaction: boolean;
}

export interface SqlStatementOutcome {
  index: number;
  /** the statement as run (shortened for the tab) */
  statement: string;
  result?: SqlResult;
  error?: { message: string; sqlState?: string; hint?: string };
}

export type ToSql =
  | { type: 'init'; title: string }
  | { type: 'batch'; batch: number; count: number; connection: SqlConnectionState }
  | { type: 'outcome'; batch: number; outcome: SqlStatementOutcome }
  | { type: 'rows'; batch: number; index: number; rows: SqlValue[][]; more: boolean }
  | { type: 'done'; batch: number; cancelled: boolean }
  | { type: 'connection'; connection: SqlConnectionState }
  | { type: 'error'; message: string };

export type SqlExportTarget = 'csv' | 'json' | 'xlsx';

export type FromSql =
  | { type: 'ready' }
  | { type: 'fetchMore'; index: number }
  | { type: 'cancel' }
  | { type: 'commit' }
  | { type: 'rollback' }
  | { type: 'autoCommit'; value: boolean }
  | { type: 'copy'; index: number }
  | { type: 'export'; index: number; format: SqlExportTarget };
