import type { FieldInfo, IndexInfo, TableInfo } from './types';

/** Minimal request interface (implemented by ProjectSession) */
export interface SchemaRequester {
  request<T = unknown>(method: string, params?: Record<string, unknown>): Promise<T>;
}

interface DbSchema {
  signature?: string;
  checkedAt: number;
  tables?: TableInfo[];
  systemTables?: TableInfo[];
  fields: Map<string, FieldInfo[]>;
  indexes: Map<string, IndexInfo[]>;
  fieldNames?: Record<string, string[]>;
}

/**
 * Per-session schema cache. Entries are revalidated against schema.getSignature at most every
 * `revalidateMs`, so schema changes (new tables / fields) are picked up automatically.
 */
export class SchemaCache {
  private readonly dbs = new Map<string, DbSchema>();
  private readonly inflight = new Map<string, Promise<unknown>>();

  constructor(
    private readonly requester: SchemaRequester,
    private readonly revalidateMs = 30_000,
    private readonly now: () => number = Date.now,
  ) {}

  private key(db: string): string {
    return db.toLowerCase();
  }

  private entry(db: string): DbSchema {
    let e = this.dbs.get(this.key(db));
    if (!e) {
      e = { checkedAt: Number.NEGATIVE_INFINITY, fields: new Map(), indexes: new Map() };
      this.dbs.set(this.key(db), e);
    }
    return e;
  }

  /** Coalesces identical concurrent requests */
  private once<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const existing = this.inflight.get(key);
    if (existing) return existing as Promise<T>;
    const p = fn().finally(() => this.inflight.delete(key));
    this.inflight.set(key, p);
    return p;
  }

  /** Drops the cache of a database when its schema signature changed. Returns true when invalidated. */
  async revalidate(db: string, force = false): Promise<boolean> {
    const e = this.entry(db);
    if (!force && this.now() - e.checkedAt < this.revalidateMs) return false;
    const { signature } = await this.once(`sig:${db}`, () => this.requester.request<{ signature: string }>('schema.getSignature', { db }));
    e.checkedAt = this.now();
    if (e.signature !== undefined && e.signature !== signature) {
      this.dbs.set(this.key(db), { signature, checkedAt: e.checkedAt, fields: new Map(), indexes: new Map() });
      return true;
    }
    e.signature = signature;
    return false;
  }

  async tables(db: string, includeSystem = false): Promise<TableInfo[]> {
    await this.revalidate(db);
    const e = this.entry(db);
    if (includeSystem) {
      if (!e.systemTables)
        e.systemTables = await this.once(`sys:${db}`, () => this.requester.request<TableInfo[]>('schema.getTables', { db, includeSystem: true }));
      return e.systemTables;
    }
    if (!e.tables) e.tables = await this.once(`tables:${db}`, () => this.requester.request<TableInfo[]>('schema.getTables', { db }));
    return e.tables;
  }

  async table(db: string, name: string): Promise<TableInfo | undefined> {
    const list = name.startsWith('_') ? await this.tables(db, true) : await this.tables(db);
    return list.find((t) => t.name.toLowerCase() === name.toLowerCase());
  }

  async fields(db: string, table: string): Promise<FieldInfo[]> {
    const e = this.entry(db);
    const k = table.toLowerCase();
    if (!e.fields.has(k)) e.fields.set(k, await this.once(`f:${db}.${k}`, () => this.requester.request<FieldInfo[]>('schema.getFields', { db, table })));
    return e.fields.get(k)!;
  }

  async indexes(db: string, table: string): Promise<IndexInfo[]> {
    const e = this.entry(db);
    const k = table.toLowerCase();
    if (!e.indexes.has(k)) e.indexes.set(k, await this.once(`i:${db}.${k}`, () => this.requester.request<IndexInfo[]>('schema.getIndexes', { db, table })));
    return e.indexes.get(k)!;
  }

  async fieldNames(db: string): Promise<Record<string, string[]>> {
    const e = this.entry(db);
    if (!e.fieldNames) e.fieldNames = await this.once(`fn:${db}`, () => this.requester.request<Record<string, string[]>>('schema.getAllFieldNames', { db }));
    return e.fieldNames;
  }

  clear(db?: string): void {
    if (db) this.dbs.delete(this.key(db));
    else this.dbs.clear();
  }
}
