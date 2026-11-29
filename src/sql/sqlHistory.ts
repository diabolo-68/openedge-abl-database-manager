/** Executed SQL statements (history) and the last values of the :name parameters. Pure (unit tested). */
import type { KeyValueStore } from '../state/stores';

export interface SqlHistoryEntry {
  sql: string;
  /** project label and database */
  project: string;
  sessionId: string;
  db: string;
  /** ISO time */
  time: string;
  durationMs: number;
  /** rows read or affected */
  rows: number;
  ok: boolean;
  error?: string;
}

export const DEFAULT_HISTORY_SIZE = 200;

export class SqlHistory {
  private static readonly KEY = 'ablDbManager.sql.history';
  private static readonly PARAMS = 'ablDbManager.sql.parameters';

  constructor(
    private readonly store: KeyValueStore,
    private readonly max: () => number = () => DEFAULT_HISTORY_SIZE,
  ) {}

  entries(): SqlHistoryEntry[] {
    return this.store.get<SqlHistoryEntry[]>(SqlHistory.KEY, []);
  }

  /** Newest first; the same statement on the same database moves to the top instead of being repeated */
  async add(e: SqlHistoryEntry): Promise<void> {
    const sql = e.sql.trim();
    if (!sql) return;
    const max = Math.max(1, Math.min(10_000, Math.round(this.max()) || DEFAULT_HISTORY_SIZE));
    const rest = this.entries().filter((x) => !(x.sql === sql && x.sessionId === e.sessionId && x.db.toLowerCase() === e.db.toLowerCase()));
    await this.store.update(SqlHistory.KEY, [{ ...e, sql }, ...rest].slice(0, max));
  }

  async remove(index: number): Promise<void> {
    const all = this.entries();
    all.splice(index, 1);
    await this.store.update(SqlHistory.KEY, all);
  }

  async clear(): Promise<void> {
    await this.store.update(SqlHistory.KEY, []);
  }

  parameterValue(name: string): string | undefined {
    return this.store.get<Record<string, string>>(SqlHistory.PARAMS, {})[name.toLowerCase()];
  }

  async setParameterValue(name: string, value: string): Promise<void> {
    const all = { ...this.store.get<Record<string, string>>(SqlHistory.PARAMS, {}) };
    // re-added at the end: the most recently used names are kept
    delete all[name.toLowerCase()];
    all[name.toLowerCase()] = value;
    // bounded: the oldest names go first
    const keys = Object.keys(all);
    for (const k of keys.slice(0, Math.max(0, keys.length - 200))) delete all[k];
    await this.store.update(SqlHistory.PARAMS, all);
  }
}
