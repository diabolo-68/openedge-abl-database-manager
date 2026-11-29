/**
 * The SQL engine process (java/sql-helper.jar): one Java process per database connection, one JSON request per line
 * on stdin, one response per line on stdout. No vscode dependency (used by the integration tests).
 */
import { ChildProcessWithoutNullStreams, spawn } from 'node:child_process';
import type { Logger } from '../util/logger';
import { cleanSqlError } from './statements';

export interface SqlColumn {
  name: string;
  label: string;
  /** SQL type name (integer, varchar, numeric, date, …) */
  type: string;
  numeric: boolean;
  precision: number;
  scale: number;
}

export type SqlValue = string | number | boolean | null;

export interface SqlRowsResult {
  kind: 'rows';
  columns: SqlColumn[];
  rows: SqlValue[][];
  more: boolean;
  /** set when more rows can be fetched */
  cursor?: number;
  warnings: string[];
  autoCommit: boolean;
  durationMs: number;
}

export interface SqlCountResult {
  kind: 'count';
  count: number;
  warnings: string[];
  autoCommit: boolean;
  durationMs: number;
}

export type SqlResult = SqlRowsResult | SqlCountResult;

export interface SqlConnectInfo {
  product: string;
  driver: string;
  user: string;
  autoCommit: boolean;
  javaVersion: string;
}

export interface SqlConnectParams {
  url: string;
  user?: string;
  password?: string;
  readOnly?: boolean;
  autoCommit?: boolean;
  /** java.sql.Connection.TRANSACTION_* */
  isolation?: number;
  queryTimeout?: number;
  /** SET SCHEMA after connecting (PUB) */
  schema?: string;
}

export class SqlError extends Error {
  constructor(
    message: string,
    readonly sqlState?: string,
    readonly code?: number,
  ) {
    super(message);
    this.name = 'SqlError';
  }
}

export const ISOLATION_LEVELS: Record<string, number> = {
  'READ UNCOMMITTED': 1,
  'READ COMMITTED': 2,
  'REPEATABLE READ': 4,
  SERIALIZABLE: 8,
};

export interface EngineOptions {
  java: string;
  classPath: string;
  logger?: Logger;
  /** name in the log */
  label?: string;
}

interface Pending {
  method: string;
  resolve(v: unknown): void;
  reject(e: Error): void;
}

export class SqlEngine {
  private readonly proc: ChildProcessWithoutNullStreams;
  private readonly pending = new Map<number, Pending>();
  private nextId = 1;
  private buffer = '';
  private stderr = '';
  private exitCode: number | null | undefined;
  /** resolves when the process ended */
  readonly exited: Promise<number | null>;

  constructor(private readonly o: EngineOptions) {
    this.proc = spawn(o.java, ['-Dfile.encoding=UTF-8', '-cp', o.classPath, 'dd.sql.SqlHelper'], { stdio: 'pipe', windowsHide: true });
    this.proc.stdout.setEncoding('utf8');
    this.proc.stderr.setEncoding('utf8');
    this.proc.stdout.on('data', (d: string) => this.onData(d));
    this.proc.stderr.on('data', (d: string) => {
      // e.g. "Picked up JDK_JAVA_OPTIONS", or why Java could not start the engine
      this.stderr = (this.stderr + d).slice(-4000);
      for (const line of d.split(/\r?\n/).filter(Boolean)) o.logger?.debug(`sql ${o.label ?? ''}: ${line}`);
    });
    this.exited = new Promise((resolve) => {
      this.proc.on('error', (e) => {
        this.stderr += e.message;
        this.exitCode = null;
        this.failAll();
        resolve(null);
      });
      this.proc.on('exit', (code) => {
        this.exitCode = code;
        this.failAll();
        resolve(code);
      });
    });
  }

  get running(): boolean {
    return this.exitCode === undefined;
  }

  private failAll(): void {
    const why = this.exitReason();
    for (const p of this.pending.values()) p.reject(new SqlError(why));
    this.pending.clear();
  }

  /** Why the process ended, in user terms */
  exitReason(): string {
    const err = this.stderr.trim();
    if (/UnsupportedClassVersionError/.test(err)) return 'The SQL engine needs Java 8 or later: set ablDbManager.sql.javaHome to a newer Java.';
    if (/ClassNotFoundException: com\.ddtek/.test(err) || /NoClassDefFoundError: com\/ddtek/.test(err)) return 'The OpenEdge JDBC driver ($DLC/java/openedge.jar) was not found.';
    if (/ENOENT/.test(err)) return `Java was not found (${this.o.java}): set ablDbManager.sql.javaHome.`;
    const last = err.split(/\r?\n/).filter((l) => l && !/^NOTE: Picked up/.test(l)).pop();
    return `The SQL engine stopped (exit code ${this.exitCode ?? '?'})${last ? `: ${last}` : ''}`;
  }

  private onData(d: string): void {
    this.buffer += d;
    let nl: number;
    while ((nl = this.buffer.indexOf('\n')) >= 0) {
      const line = this.buffer.slice(0, nl).trim();
      this.buffer = this.buffer.slice(nl + 1);
      if (!line) continue;
      let msg: { id?: number; result?: unknown; error?: { message: string; sqlState?: string; code?: number } };
      try {
        msg = JSON.parse(line);
      } catch {
        this.o.logger?.warn(`sql ${this.o.label ?? ''}: unexpected output ${line.slice(0, 200)}`);
        continue;
      }
      const p = msg.id !== undefined ? this.pending.get(msg.id) : undefined;
      if (!p) continue;
      this.pending.delete(msg.id!);
      if (msg.error) p.reject(new SqlError(cleanSqlError(msg.error.message), msg.error.sqlState, msg.error.code));
      else p.resolve(msg.result);
    }
  }

  request<T>(method: string, params: Record<string, unknown> = {}): Promise<T> {
    if (!this.running) return Promise.reject(new SqlError(this.exitReason()));
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { method, resolve: resolve as (v: unknown) => void, reject });
      this.proc.stdin.write(JSON.stringify({ id, method, params }) + '\n');
    });
  }

  hello(): Promise<{ javaVersion: string; javaHome: string }> {
    return this.request('hello');
  }

  connect(p: SqlConnectParams): Promise<SqlConnectInfo> {
    return this.request('connect', { ...p });
  }

  /** One statement; check: the text the read-only check looks at (the statement without comments) */
  execute(sql: string, opts: { params?: SqlValue[]; maxRows?: number; check?: string } = {}): Promise<SqlResult> {
    return this.request('execute', { sql, params: opts.params ?? [], maxRows: opts.maxRows ?? 1000, check: opts.check });
  }

  fetch(cursor: number, maxRows = 1000): Promise<{ rows: SqlValue[][]; more: boolean }> {
    return this.request('fetch', { cursor, maxRows });
  }

  /** Cancels the running statement; false when nothing runs */
  cancel(): Promise<boolean> {
    return this.request('cancel');
  }

  commit(): Promise<boolean> {
    return this.request('commit');
  }

  rollback(): Promise<boolean> {
    return this.request('rollback');
  }

  setAutoCommit(value: boolean): Promise<boolean> {
    return this.request('setAutoCommit', { value });
  }

  /** Ends the process (an open transaction is rolled back by the engine) */
  async stop(): Promise<void> {
    if (!this.running) return;
    this.proc.stdin.end(JSON.stringify({ id: 0, method: 'exit' }) + '\n');
    const timer = setTimeout(() => this.proc.kill(), 5000);
    await this.exited;
    clearTimeout(timer);
  }
}
