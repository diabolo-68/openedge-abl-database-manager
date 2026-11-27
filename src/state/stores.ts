import { EMPTY_LAYOUT, TableLayout } from '../data/messages';

/** Subset of vscode.Memento (globalState / workspaceState), so stores are unit-testable */
export interface KeyValueStore {
  get<T>(key: string): T | undefined;
  get<T>(key: string, defaultValue: T): T;
  update(key: string, value: unknown): Thenable<void> | Promise<void>;
}

export class MemoryStore implements KeyValueStore {
  readonly data = new Map<string, unknown>();
  get<T>(key: string, defaultValue?: T): T {
    return (this.data.has(key) ? this.data.get(key) : defaultValue) as T;
  }
  async update(key: string, value: unknown): Promise<void> {
    if (value === undefined) this.data.delete(key);
    else this.data.set(key, JSON.parse(JSON.stringify(value)));
  }
}

/** Database independent table key (like DataDigger favourites) or db qualified */
export function tableKey(db: string, table: string, dbIndependent = false): string {
  return (dbIndependent ? table : `${db}.${table}`).toLowerCase();
}

export class LayoutStore {
  constructor(private readonly store: KeyValueStore) {}

  get(db: string, table: string): TableLayout {
    const l = this.store.get<Partial<TableLayout>>(`layout:${tableKey(db, table)}`);
    return { ...EMPTY_LAYOUT, ...(l ?? {}) };
  }

  /** true when the user saved a layout for the table */
  has(db: string, table: string): boolean {
    return this.store.get(`layout:${tableKey(db, table)}`) !== undefined;
  }

  async set(db: string, table: string, layout: TableLayout): Promise<void> {
    await this.store.update(`layout:${tableKey(db, table)}`, layout);
  }

  async reset(db: string, table: string): Promise<void> {
    await this.store.update(`layout:${tableKey(db, table)}`, undefined);
  }
}

/** Query history per table, most recent first, failed queries are never added */
export class HistoryStore {
  constructor(
    private readonly store: KeyValueStore,
    private readonly max: () => number = () => 20,
  ) {}

  get(db: string, table: string): string[] {
    return this.store.get<string[]>(`history:${tableKey(db, table)}`, []);
  }

  async add(db: string, table: string, query: string): Promise<string[]> {
    const q = query.trim();
    if (!q) return this.get(db, table);
    const list = [q, ...this.get(db, table).filter((h) => h !== q)].slice(0, Math.max(1, this.max()));
    await this.store.update(`history:${tableKey(db, table)}`, list);
    return list;
  }

  async clear(db: string, table: string): Promise<void> {
    await this.store.update(`history:${tableKey(db, table)}`, undefined);
  }
}
