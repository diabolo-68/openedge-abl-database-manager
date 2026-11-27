// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';
import type { FromWebview, InitMessage } from '../../src/data/messages';
import { EMPTY_LAYOUT } from '../../src/data/messages';
import { differences, primaryKeyLabel, recordText, tableFromWord } from '../../src/data/recordDiff';
import type { QueryColumn } from '../../src/query/types';
import type { FieldInfo, IndexInfo } from '../../src/schema/types';
import { DEFAULT_GROUP, FavouritesStore, SavedQueryStore } from '../../src/state/favourites';
import { MemoryStore } from '../../src/state/stores';
import { TableView } from '../../webview/tableView';

describe('favourites', () => {
  it('stores database independent tables in groups', async () => {
    const f = new FavouritesStore(new MemoryStore());
    expect(f.groups()).toEqual([]);
    await f.add('Customer');
    await f.add('customer');
    await f.add('Order');
    await f.add('Item', 'Stock');
    expect(f.groups()).toEqual([DEFAULT_GROUP, 'Stock']);
    expect(f.tables(DEFAULT_GROUP)).toEqual(['Customer', 'Order']);
    expect(f.isFavourite('ITEM')).toBe(true);
    expect(f.groupsOf('item')).toEqual(['Stock']);
    await f.remove('order');
    expect(f.tables(DEFAULT_GROUP)).toEqual(['Customer']);
  });

  it('creates, renames and deletes groups', async () => {
    const f = new FavouritesStore(new MemoryStore());
    await f.createGroup(' Sales ');
    await f.add('Order', 'Sales');
    await f.renameGroup('Sales', 'Orders');
    expect(f.tables('Orders')).toEqual(['Order']);
    await f.createGroup('X');
    await expect(f.renameGroup('Orders', 'X')).rejects.toThrow(/already exists/);
    await expect(f.createGroup('  ')).rejects.toThrow(/empty/);
    await f.deleteGroup('Orders');
    expect(f.groups()).toEqual(['X']);
  });
});

describe('saved queries', () => {
  it('saves, replaces, lists and removes queries per table', async () => {
    const q = new SavedQueryStore(new MemoryStore());
    await q.save('s2k', 'Customer', { name: 'usa', where: 'country = "USA"', filters: {}, sort: [] });
    await q.save('s2k', 'Customer', { name: 'big', where: 'creditlimit > 10000', filters: { Name: 'a' }, sort: [{ field: 'Name', desc: true }] });
    await q.save('s2k', 'Customer', { name: 'usa', where: 'country = "USA" and x', filters: {}, sort: [] });
    expect(q.list('s2k', 'Customer').map((x) => x.name)).toEqual(['big', 'usa']);
    expect(q.get('S2K', 'customer', 'usa')?.where).toBe('country = "USA" and x');
    expect(q.list('s2k', 'Order')).toEqual([]);
    await q.remove('s2k', 'Customer', 'big');
    expect(q.list('s2k', 'Customer')).toHaveLength(1);
    await expect(q.save('s2k', 'Customer', { name: '', where: '', filters: {}, sort: [] })).rejects.toThrow(/empty/);
  });
});

describe('record helpers', () => {
  const fields = [
    { name: 'B', order: 20 },
    { name: 'A', order: 10 },
  ] as FieldInfo[];

  it('writes records in schema order for the diff editor', () => {
    expect(recordText(fields, { B: 2, A: 1, Z: 3 })).toBe('{\n  "A": 1,\n  "B": 2,\n  "Z": 3\n}\n');
  });

  it('lists the differing fields', () => {
    expect(differences({ A: 1, B: [1, 2], C: null }, { A: 1, B: [1, 3], D: 4 })).toEqual(['B', 'D']);
  });

  it('labels a record with its primary key values', () => {
    const idx = [
      { name: 'x', primary: false, unique: true, fields: [{ name: 'A' }] },
      { name: 'pk', primary: true, unique: true, fields: [{ name: 'A' }, { name: 'B' }] },
    ] as IndexInfo[];
    expect(primaryKeyLabel(idx, { A: 3000, B: null })).toBe('3000 | ?');
    expect(primaryKeyLabel([], { A: 1 })).toBe('');
  });

  it('finds the table referenced at the cursor', () => {
    const known = [
      { db: 's2k', table: 'Customer' },
      { db: 'other', table: 'Customer' },
      { db: 's2k', table: 'Order' },
    ];
    expect(tableFromWord('customer', known)).toEqual({ db: 's2k', table: 'Customer' });
    expect(tableFromWord('other.Customer', known)).toEqual({ db: 'other', table: 'Customer' });
    expect(tableFromWord('Order.OrderNum', known)).toEqual({ db: 's2k', table: 'Order' });
    expect(tableFromWord('s2k.Order.OrderDate', known)).toEqual({ db: 's2k', table: 'Order' });
    expect(tableFromWord('nothing', known)).toBeUndefined();
  });
});

describe('table webview (phase 6)', () => {
  let sent: FromWebview[];
  let view: TableView;
  const columns: QueryColumn[] = [{ key: 'Name', field: 'Name', index: 0, type: 'character', format: 'x(8)', label: '' }];
  const init: InitMessage = {
    type: 'init',
    db: 's2k',
    table: 'Customer',
    title: 's2k.Customer',
    fields: [{ name: 'Name', type: 'character', extent: 0, format: 'x(8)', label: 'Name', columnLabel: 'Name' } as FieldInfo],
    indexes: [],
    layout: EMPTY_LAYOUT,
    history: [],
    where: '',
    readOnly: true,
    batchSize: 10,
    autoRun: false,
    inlineEdit: false,
  };

  beforeEach(() => {
    sent = [];
    document.body.innerHTML = '<div id="app"></div>';
    view = new TableView(document.getElementById('app')!, { postMessage: (m) => sent.push(m), getState: () => undefined, setState: () => undefined });
    view.receive(init);
  });

  it('applies a saved query with filters and sort', () => {
    view.receive({ type: 'setQuery', where: 'x = 1', run: true, filters: { Name: 'ab' }, sort: [{ field: 'Name', desc: true }] });
    expect(sent.pop()).toEqual({ type: 'run', where: 'x = 1', filters: { Name: 'ab' }, sort: [{ field: 'Name', desc: true }] });
    expect(document.querySelector<HTMLInputElement>('input.filter[data-key="Name"]')!.value).toBe('ab');
  });

  it('compares exactly two records, also when read-only', () => {
    view.receive({ type: 'result', columns, rows: [0, 1, 2].map((i) => ({ r: `0x${i}`, i, v: [`n${i}`], d: [`n${i}`] })), append: false, done: true, ms: 1, query: '' });
    view.selection.click(0, false, false);
    view.action('compare');
    expect(sent).toEqual([]);
    view.selection.click(2, true, false);
    view.action('compare');
    expect(sent.pop()).toEqual({ type: 'action', action: 'compare', rowids: ['0x0', '0x2'] });
    view.action('queries');
    expect(sent.pop()).toEqual({ type: 'action', action: 'queries', rowids: [] });
    view.action('favourite');
    expect(sent.pop()).toEqual({ type: 'action', action: 'favourite', rowids: [] });
  });

  it('moves the focus with Alt+W / Alt+F / Alt+G', () => {
    const app = document.getElementById('app')!;
    app.dispatchEvent(new KeyboardEvent('keydown', { key: 'w', altKey: true, bubbles: true }));
    expect(document.activeElement?.id).toBe('query');
    app.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', altKey: true, bubbles: true }));
    expect((document.activeElement as HTMLElement).classList.contains('filter')).toBe(true);
    app.dispatchEvent(new KeyboardEvent('keydown', { key: 'g', altKey: true, bubbles: true }));
    expect(document.activeElement?.id).toBe('grid');
  });
});
