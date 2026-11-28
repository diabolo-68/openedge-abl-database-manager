/** Messages between the database log viewer and the extension (bundled on both sides) */
import type { HighlightRule } from './highlight';
import type { LogColumn, LogEntry, LogFilters, LogViewOptions } from './logParser';

/** Rows sent to the webview per page (virtual scrolling) */
export const LOG_PAGE_SIZE = 200;

export interface LogDatabase {
  /** the .lg file */
  file: string;
  /** database name, with its projects when several projects use it */
  label: string;
}

export type ToLog =
  | { type: 'init'; columns: LogColumn[]; view: LogViewOptions; rules: HighlightRule[]; follow: boolean }
  | { type: 'databases'; list: LogDatabase[]; selected: string }
  | { type: 'reset' }
  | { type: 'loading' }
  | { type: 'page'; entries: LogEntry[]; start: number; total: number; filtered: number; scrollToEnd: boolean }
  | { type: 'appended'; total: number; filtered: number; added: number }
  | { type: 'file'; text: string; title: string }
  | { type: 'filterOptions'; processes: string[]; pids: string[] }
  | { type: 'error'; message: string }
  | { type: 'regexError'; message: string }
  | { type: 'rules'; rules: HighlightRule[] }
  | { type: 'columns'; columns: LogColumn[] };

export type FromLog =
  | { type: 'ready' }
  | { type: 'select'; file: string }
  | { type: 'refresh' }
  | { type: 'filter'; filters: LogFilters }
  | { type: 'follow'; follow: boolean }
  | { type: 'page'; start: number }
  | { type: 'openInEditor'; line?: number }
  | { type: 'saveRules'; rules: HighlightRule[] }
  | { type: 'saveColumns'; columns: LogColumn[] }
  | { type: 'resetColumns' }
  | { type: 'saveView'; view: LogViewOptions };
