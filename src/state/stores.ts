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

/**
 * Write-through cache in front of a vscode.Memento: reads never depend on the Memento's asynchronous storage round
 * trip (VS Code can briefly return an older value right after an update, seen in the e2e tests).
 */
export class CachedStore implements KeyValueStore {
  private readonly cache = new Map<string, unknown>();
  constructor(private readonly inner: KeyValueStore) {}
  get<T>(key: string, defaultValue?: T): T {
    if (this.cache.has(key)) {
      const v = this.cache.get(key);
      return (v === undefined ? defaultValue : v) as T;
    }
    return this.inner.get<T>(key, defaultValue as T);
  }
  async update(key: string, value: unknown): Promise<void> {
    this.cache.set(key, value === undefined ? undefined : JSON.parse(JSON.stringify(value)));
    await this.inner.update(key, value);
  }
}

/** Database independent table key (like DataDigger favourites) or db qualified */
export function tableKey(db: string, table: string, dbIndependent = false): string {
  return (dbIndependent ? table : `${db}.${table}`).toLowerCase();
}

export class LayoutStore {
  /** write-through cache: reads never depend on the Memento's asynchronous storage round trip */
  private readonly cache = new Map<string, TableLayout | undefined>();

  constructor(private readonly store: KeyValueStore) {}

  private key(db: string, table: string): string {
    return `layout:${tableKey(db, table)}`;
  }

  private raw(db: string, table: string): Partial<TableLayout> | undefined {
    const k = this.key(db, table);
    return this.cache.has(k) ? this.cache.get(k) : this.store.get<Partial<TableLayout>>(k);
  }

  get(db: string, table: string): TableLayout {
    return { ...EMPTY_LAYOUT, ...(this.raw(db, table) ?? {}) };
  }

  /** true when the user saved a layout for the table */
  has(db: string, table: string): boolean {
    return this.raw(db, table) !== undefined;
  }

  async set(db: string, table: string, layout: TableLayout): Promise<void> {
    const copy = JSON.parse(JSON.stringify(layout)) as TableLayout;
    this.cache.set(this.key(db, table), copy);
    await this.store.update(this.key(db, table), copy);
  }

  async reset(db: string, table: string): Promise<void> {
    this.cache.set(this.key(db, table), undefined);
    await this.store.update(this.key(db, table), undefined);
  }
}

/** Named views per table: column sets (visible fields, order, formats, widths) saved under a name */
export class ViewStore {
  constructor(private readonly store: KeyValueStore) {}

  private key(db: string, table: string): string {
    return `views:${tableKey(db, table)}`;
  }

  private all(db: string, table: string): Record<string, TableLayout> {
    return { ...(this.store.get<Record<string, TableLayout>>(this.key(db, table)) ?? {}) };
  }

  names(db: string, table: string): string[] {
    return Object.keys(this.all(db, table)).sort((a, b) => a.localeCompare(b));
  }

  get(db: string, table: string, name: string): TableLayout | undefined {
    const l = this.all(db, table)[name];
    return l ? { ...EMPTY_LAYOUT, ...l } : undefined;
  }

  async save(db: string, table: string, name: string, layout: TableLayout): Promise<void> {
    const n = name.trim();
    if (!n) throw new Error('View name is empty');
    await this.store.update(this.key(db, table), { ...this.all(db, table), [n]: JSON.parse(JSON.stringify(layout)) });
  }

  async remove(db: string, table: string, name: string): Promise<void> {
    const all = this.all(db, table);
    delete all[name];
    await this.store.update(this.key(db, table), Object.keys(all).length ? all : undefined);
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
