import type { SortSpec } from '../query/queryBuilder';
import { KeyValueStore, tableKey } from './stores';

export const DEFAULT_GROUP = 'Favourites';

interface FavouritesData {
  /** group name → table names (database independent, like DataDigger) */
  groups: Record<string, string[]>;
}

/** Favourite tables in named groups, independent of the database they live in. */
export class FavouritesStore {
  private static readonly KEY = 'favourites';
  constructor(private readonly store: KeyValueStore) {}

  private data(): FavouritesData {
    const d = this.store.get<FavouritesData>(FavouritesStore.KEY);
    return { groups: { ...(d?.groups ?? {}) } };
  }

  private async save(d: FavouritesData): Promise<void> {
    await this.store.update(FavouritesStore.KEY, d);
  }

  groups(): string[] {
    return Object.keys(this.data().groups).sort((a, b) => (a === DEFAULT_GROUP ? -1 : b === DEFAULT_GROUP ? 1 : a.localeCompare(b)));
  }

  tables(group: string): string[] {
    return [...(this.data().groups[group] ?? [])].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }));
  }

  isFavourite(table: string): boolean {
    const t = table.toLowerCase();
    return Object.values(this.data().groups).some((list) => list.some((x) => x.toLowerCase() === t));
  }

  groupsOf(table: string): string[] {
    const t = table.toLowerCase();
    return Object.entries(this.data().groups)
      .filter(([, list]) => list.some((x) => x.toLowerCase() === t))
      .map(([g]) => g);
  }

  async add(table: string, group = DEFAULT_GROUP): Promise<void> {
    const d = this.data();
    const list = d.groups[group] ?? [];
    if (!list.some((x) => x.toLowerCase() === table.toLowerCase())) list.push(table);
    d.groups[group] = list;
    await this.save(d);
  }

  async remove(table: string, group?: string): Promise<void> {
    const d = this.data();
    for (const g of group ? [group] : Object.keys(d.groups)) {
      if (d.groups[g]) d.groups[g] = d.groups[g].filter((x) => x.toLowerCase() !== table.toLowerCase());
    }
    await this.save(d);
  }

  async createGroup(name: string): Promise<void> {
    const d = this.data();
    if (!name.trim()) throw new Error('Group name is empty');
    d.groups[name.trim()] ??= [];
    await this.save(d);
  }

  async renameGroup(from: string, to: string): Promise<void> {
    const d = this.data();
    if (!d.groups[from]) throw new Error(`No group ${from}`);
    if (!to.trim()) throw new Error('Group name is empty');
    if (d.groups[to] && to !== from) throw new Error(`Group ${to} already exists`);
    const list = d.groups[from];
    delete d.groups[from];
    d.groups[to.trim()] = list;
    await this.save(d);
  }

  async deleteGroup(name: string): Promise<void> {
    const d = this.data();
    delete d.groups[name];
    await this.save(d);
  }
}

export interface SavedQuery {
  name: string;
  where: string;
  filters: Record<string, string>;
  sort: SortSpec[];
  /** named view applied with the query */
  view?: string;
}

/** Named queries per table */
export class SavedQueryStore {
  constructor(private readonly store: KeyValueStore) {}

  private key(db: string, table: string): string {
    return `queries:${tableKey(db, table)}`;
  }

  list(db: string, table: string): SavedQuery[] {
    return [...this.store.get<SavedQuery[]>(this.key(db, table), [])].sort((a, b) => a.name.localeCompare(b.name));
  }

  get(db: string, table: string, name: string): SavedQuery | undefined {
    return this.list(db, table).find((q) => q.name === name);
  }

  async save(db: string, table: string, q: SavedQuery): Promise<void> {
    if (!q.name.trim()) throw new Error('Query name is empty');
    const list = this.store.get<SavedQuery[]>(this.key(db, table), []).filter((x) => x.name !== q.name);
    list.push({ ...q, name: q.name.trim() });
    await this.store.update(this.key(db, table), list);
  }

  async remove(db: string, table: string, name: string): Promise<void> {
    await this.store.update(
      this.key(db, table),
      this.store.get<SavedQuery[]>(this.key(db, table), []).filter((x) => x.name !== name),
    );
  }
}
