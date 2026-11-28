/**
 * Database .lg files: parsing, classification, filters, table layout. Pure (unit tested; also bundled in the webview).
 * Ported from the OpenEdge ABL - Project Manager (same author, MIT).
 */

export type LogLevel = 'error' | 'warning' | 'info';

/** Lines that mean the database is in trouble even when logged as informational */
const ERROR_PATTERNS: readonly RegExp[] = [
  /abnormal shutdown/i,
  /SYSTEM ERROR/,
  /lock table overflow/i,
  /out of free shared memory/i,
  /bi file is too large/i,
  /disk is full|no space left on device/i,
];

/**
 * Classifies one .lg line. OpenEdge writes lines like
 * `[2026/09/03@14:25:31.123+0200] P-1234 T-5678 I BROKER  0: (452) Login by ...`
 * where the letter after the thread id is the severity (I, W, F).
 */
export function classifyLogLine(line: string): LogLevel | undefined {
  if (line.trim() === '') return undefined;
  if (ERROR_PATTERNS.some((p) => p.test(line))) return 'error';
  const severity = /^\[[^\]]+\]\s+P-\d+\s+T-\d+\s+([IWF])\s/.exec(line)?.[1];
  if (severity === 'F') return 'error';
  if (severity === 'W') return 'warning';
  return 'info';
}

/** One line of a database .lg file */
export interface LogEntry {
  readonly line: number;
  readonly timestamp: string;
  readonly pid: string;
  readonly tid: string;
  /** severity letter written by OpenEdge: I, W or F (empty for unparsed lines) */
  readonly severity: string;
  /** process type and user number, e.g. "BROKER 0" or "ABL 5" */
  readonly process: string;
  readonly messageNumber: string;
  readonly message: string;
  readonly level: LogLevel;
}

export interface LogFilters {
  /** 'error' keeps errors, 'warning' keeps warnings and errors */
  readonly level?: 'error' | 'warning';
  readonly process?: string;
  readonly pid?: string;
  readonly messageNumber?: string;
  readonly searchText?: string;
  readonly searchRegex?: boolean;
}

/** the user number is absent for utilities and single-user sessions: `I DBUTIL : (451) …`, `I ABL : (451) …` */
const LINE_PATTERN = /^\[([^\]]+)\]\s+P-(\d+)\s+T-(\d+)\s+([IWF])\s+(?:(\S+)\s+(?:(\d+)\s*)?:\s*)?(?:\((-?\d+|-----)\)\s*)?(.*)$/;

/** `2026/09/03@14:25:31.123+0200` → `2026/09/03 14:25:31.123+0200` */
export function formatLogTimestamp(raw: string): string {
  return raw.replace('@', ' ');
}

export function parseLogLine(text: string, line: number): LogEntry {
  const m = LINE_PATTERN.exec(text);
  const level = classifyLogLine(text) ?? 'info';
  if (!m) return { line, timestamp: '', pid: '', tid: '', severity: '', process: '', messageNumber: '', message: text, level };
  return {
    line,
    timestamp: formatLogTimestamp(m[1]),
    pid: m[2],
    tid: m[3],
    severity: m[4],
    process: m[5] ? (m[6] ? `${m[5]} ${m[6]}` : m[5]) : '',
    messageNumber: m[7] && m[7] !== '-----' ? m[7] : '',
    message: m[8].trimEnd(),
    level,
  };
}

/** Parses log text; blank lines are skipped but counted, so line numbers match the file */
export function parseLog(text: string, firstLine = 1): LogEntry[] {
  const out: LogEntry[] = [];
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) if (lines[i].trim() !== '') out.push(parseLogLine(lines[i], firstLine + i));
  return out;
}

/** Number of lines in a chunk (a trailing newline does not start a new line) */
export function countLines(text: string): number {
  if (text === '') return 0;
  const newlines = text.split('\n').length - 1;
  return text.endsWith('\n') ? newlines : newlines + 1;
}

/** Error message of an invalid (case-insensitive) regex, undefined when valid */
export function regexError(pattern: string): string | undefined {
  try {
    new RegExp(pattern, 'i');
    return undefined;
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
}

/** Predicate for the filters. Throws for an invalid search regex (check with regexError first). */
export function logEntryFilter(filters: LogFilters): (entry: LogEntry) => boolean {
  const searchText = filters.searchText?.trim() ?? '';
  const searchRegex = searchText && filters.searchRegex ? new RegExp(searchText, 'i') : undefined;
  const searchLower = searchText.toLowerCase();
  const messageNumber = filters.messageNumber?.trim().replace(/^\((.*)\)$/, '$1') ?? '';
  return (e) => {
    if (filters.level === 'error' && e.level !== 'error') return false;
    if (filters.level === 'warning' && e.level === 'info') return false;
    if (filters.process && e.process.split(' ')[0] !== filters.process) return false;
    if (filters.pid && e.pid !== filters.pid) return false;
    if (messageNumber && e.messageNumber !== messageNumber) return false;
    if (!searchText) return true;
    const hay = `${e.timestamp} ${e.process} ${e.messageNumber} ${e.message}`;
    return searchRegex ? searchRegex.test(hay) : hay.toLowerCase().includes(searchLower);
  };
}

export interface LogFilterOptions {
  readonly processes: string[];
  readonly pids: string[];
}

/** Distinct process types and PIDs for the filter lists */
export function collectFilterOptions(entries: readonly LogEntry[]): LogFilterOptions {
  const processes = new Set<string>();
  const pids = new Set<string>();
  for (const e of entries) {
    if (e.process) processes.add(e.process.split(' ')[0]);
    if (e.pid) pids.add(e.pid);
  }
  return { processes: [...processes].sort(), pids: [...pids].sort((a, b) => Number(a) - Number(b)) };
}

// ------------------------------------------------------------------ table layout and view options

export const LOG_COLUMN_IDS = ['lineNumber', 'timestamp', 'pid', 'tid', 'severity', 'process', 'messageNumber', 'message'] as const;
export type LogColumnId = (typeof LOG_COLUMN_IDS)[number];

export const LOG_COLUMN_LABELS: Record<LogColumnId, string> = {
  lineNumber: '#',
  timestamp: 'Timestamp',
  pid: 'PID',
  tid: 'TID',
  severity: 'Sev',
  process: 'Process',
  messageNumber: 'Msg #',
  message: 'Message',
};

export interface LogColumn {
  readonly id: LogColumnId;
  readonly visible: boolean;
  readonly width: number;
}

export const DEFAULT_LOG_COLUMNS: readonly LogColumn[] = [
  { id: 'lineNumber', visible: true, width: 60 },
  { id: 'timestamp', visible: true, width: 210 },
  { id: 'pid', visible: true, width: 70 },
  { id: 'tid', visible: false, width: 70 },
  { id: 'severity', visible: true, width: 40 },
  { id: 'process', visible: true, width: 90 },
  { id: 'messageNumber', visible: true, width: 70 },
  { id: 'message', visible: true, width: 700 },
];

const MIN_COLUMN_WIDTH = 30;
const MAX_COLUMN_WIDTH = 800;

/**
 * Validates a stored layout: unknown or duplicate columns are dropped, missing ones appended, widths clamped (the
 * message column may grow beyond the cap) and at least one column stays visible.
 */
export function normalizeLogColumns(value: unknown): LogColumn[] {
  if (!Array.isArray(value)) return DEFAULT_LOG_COLUMNS.map((c) => ({ ...c }));
  const defaults = new Map(DEFAULT_LOG_COLUMNS.map((c) => [c.id, c]));
  const seen = new Set<LogColumnId>();
  const out: LogColumn[] = [];
  for (const candidate of value) {
    if (typeof candidate !== 'object' || candidate === null) continue;
    const c = candidate as Partial<LogColumn>;
    const id = c.id as LogColumnId;
    if (!LOG_COLUMN_IDS.includes(id) || seen.has(id)) continue;
    seen.add(id);
    const fallback = defaults.get(id)!;
    const width = typeof c.width === 'number' && Number.isFinite(c.width) ? Math.max(MIN_COLUMN_WIDTH, Math.round(c.width)) : fallback.width;
    out.push({ id, visible: typeof c.visible === 'boolean' ? c.visible : fallback.visible, width: id === 'message' ? width : Math.min(MAX_COLUMN_WIDTH, width) });
  }
  for (const c of DEFAULT_LOG_COLUMNS) if (!seen.has(c.id)) out.push({ ...c });
  if (!out.some((c) => c.visible)) return out.map((c) => ({ ...c, visible: c.id === 'message' }));
  return out;
}

export const MIN_LOG_FONT_SIZE = 8;
export const MAX_LOG_FONT_SIZE = 32;
export const DEFAULT_LOG_FONT_SIZE = 12;

export interface LogViewOptions {
  readonly compact: boolean;
  readonly fontFamily: string;
  readonly fontSize: number;
}

/**
 * Validates view options. The font family keeps only characters valid in an unquoted CSS font-family list, so it
 * cannot break out of the style declaration.
 */
export function normalizeLogViewOptions(value: unknown): LogViewOptions {
  const o = (typeof value === 'object' && value !== null ? value : {}) as Record<string, unknown>;
  const fontFamily =
    typeof o.fontFamily === 'string'
      ? o.fontFamily
          .replace(/[^A-Za-z0-9 ,._-]/g, '')
          .replace(/\s+/g, ' ')
          .trim()
          .slice(0, 200)
      : '';
  const fontSize = typeof o.fontSize === 'number' && Number.isFinite(o.fontSize) ? Math.min(MAX_LOG_FONT_SIZE, Math.max(MIN_LOG_FONT_SIZE, Math.round(o.fontSize))) : DEFAULT_LOG_FONT_SIZE;
  return { compact: o.compact === true, fontFamily, fontSize };
}
