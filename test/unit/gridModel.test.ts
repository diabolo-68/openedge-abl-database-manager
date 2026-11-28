import { describe, expect, it } from 'vitest';
import { EMPTY_LAYOUT } from '../../src/data/messages';
import type { QueryColumn, QueryRow } from '../../src/query/types';
import { CachedStore, HistoryStore, LayoutStore, MemoryStore, tableKey } from '../../src/state/stores';
import { Selection, aggregate, historyStep, moveField, orderColumns, rowsToTsv, setFormat, toggleHidden, visibleColumns } from '../../webview/gridModel';
import { columnsFromFields, toColumnFilters } from '../../src/data/columns';

const col = (key: string, type = 'character', field = key.replace(/\[\d+\]$/, ''), index = /\[(\d+)\]/.exec(key)?.[1]): QueryColumn => ({
  key,
  field,
  index: index ? Number(index) : 0,
  type,
  format: 'x(8)',
  label: '',
});
const COLS = [col('A'), col('B', 'integer'), col('C[1]', 'decimal'), col('C[2]', 'decimal'), col('D')];
const row = (v: unknown[]): QueryRow => ({ r: '0x1', i: 1, v, d: v.map(String) });

describe('column layout', () => {
  it('orders columns and keeps unknown ones in schema order', () => {
    expect(orderColumns(COLS, ['D', 'B']).map((c) => c.key)).toEqual(['D', 'B', 'A', 'C[1]', 'C[2]']);
    expect(orderColumns(COLS, ['C']).map((c) => c.key)).toEqual(['C[1]', 'C[2]', 'A', 'B', 'D']);
  });

  it('hides fields (all extent elements)', () => {
    const l = toggleHidden(EMPTY_LAYOUT, 'C', true);
    expect(visibleColumns(COLS, l).map((c) => c.key)).toEqual(['A', 'B', 'D']);
    expect(toggleHidden(l, 'C', false).hidden).toEqual([]);
  });

  it('moves a field with its extent elements', () => {
    const l = moveField(COLS, EMPTY_LAYOUT, 'C', -1);
    expect(visibleColumns(COLS, l).map((c) => c.key)).toEqual(['A', 'C[1]', 'C[2]', 'B', 'D']);
    expect(moveField(COLS, EMPTY_LAYOUT, 'A', -1)).toBe(EMPTY_LAYOUT);
  });

  it('sets and clears format overrides', () => {
    const l = setFormat(EMPTY_LAYOUT, 'B', ' >>9 ');
    expect(l.formats).toEqual({ B: '>>9' });
    expect(setFormat(l, 'B', '').formats).toEqual({});
  });
});

describe('selection', () => {
  it('supports click, ctrl-click and shift-click', () => {
    const s = new Selection();
    s.click(2, false, false);
    expect(s.indexes()).toEqual([2]);
    s.click(5, false, true);
    expect(s.indexes()).toEqual([2, 3, 4, 5]);
    s.click(3, true, false);
    expect(s.indexes()).toEqual([2, 4, 5]);
    s.click(0, false, false);
    expect(s.indexes()).toEqual([0]);
    s.selectAll(3);
    expect(s.size).toBe(3);
    s.clear();
    expect(s.size).toBe(0);
  });
});

describe('copy and aggregates', () => {
  it('builds TSV with header, unknown values and escaping', () => {
    const tsv = rowsToTsv([COLS[0], COLS[1]], COLS, [row(['x\ty', 1, 0, 0, '']), row([null, 2, 0, 0, ''])]);
    expect(tsv).toBe('A\tB\n"x\ty"\t1\n?\t2');
  });

  it('computes sum / min / max / avg, ignoring unknown values', () => {
    expect(aggregate([row([0, 1]), row([0, 5]), row([0, null])], 1)).toEqual({ count: 2, sum: 6, min: 1, max: 5, avg: 3 });
    expect(aggregate([row(['a'])], 0)).toBeUndefined();
  });

  it('steps through history', () => {
    expect(historyStep(-1, 1, 3)).toBe(0);
    expect(historyStep(2, 1, 3)).toBe(2);
    expect(historyStep(0, -1, 3)).toBe(-1);
    expect(historyStep(-1, -1, 3)).toBe(-1);
  });
});

describe('panel helpers', () => {
  it('expands extent fields from the schema', () => {
    const cols = columnsFromFields([
      { name: 'A', type: 'integer', extent: 0, format: '>9', label: 'Aa', columnLabel: '' } as never,
      { name: 'Q', type: 'decimal', extent: 2, format: '>9', label: '', columnLabel: 'Quota' } as never,
    ]);
    expect(cols.map((c) => c.key)).toEqual(['A', 'Q[1]', 'Q[2]']);
    expect(cols[2]).toMatchObject({ field: 'Q', index: 2, label: 'Quota' });
  });

  it('maps filter keys to column filters', () => {
    expect(toColumnFilters({ A: 'x', 'C[2]': '>1', B: ' ', Z: 'unknown' }, COLS)).toEqual([
      { field: 'A', index: 0, type: 'character', value: 'x' },
      { field: 'C', index: 2, type: 'decimal', value: '>1' },
    ]);
  });
});

describe('state stores', () => {
  it('stores layouts per table', async () => {
    const s = new LayoutStore(new MemoryStore());
    expect(s.get('s2k', 'Customer')).toEqual(EMPTY_LAYOUT);
    await s.set('s2k', 'Customer', { ...EMPTY_LAYOUT, hidden: ['Phone'] });
    expect(s.get('S2K', 'customer').hidden).toEqual(['Phone']);
    await s.reset('s2k', 'Customer');
    expect(s.get('s2k', 'Customer')).toEqual(EMPTY_LAYOUT);
  });

  it('keeps a deduplicated, bounded query history (most recent first)', async () => {
    let max = 3;
    const h = new HistoryStore(new MemoryStore(), () => max);
    await h.add('db', 't', 'a');
    await h.add('db', 't', 'b');
    await h.add('db', 't', 'a');
    expect(h.get('db', 't')).toEqual(['a', 'b']);
    await h.add('db', 't', 'c');
    await h.add('db', 't', 'd');
    expect(h.get('db', 't')).toEqual(['d', 'c', 'a']);
    await h.add('db', 't', '   ');
    expect(h.get('db', 't')).toHaveLength(3);
    max = 1;
    expect(await h.add('db', 't', 'e')).toEqual(['e']);
  });

  it('reads through a write-through cache', async () => {
    const inner = new MemoryStore();
    const c = new CachedStore(inner);
    await c.update('k', { a: 1 });
    // a stale read of the underlying store must not leak through
    inner.data.set('k', { a: 0 });
    expect(c.get('k')).toEqual({ a: 1 });
    await c.update('k', undefined);
    expect(c.get('k', 'default')).toBe('default');
    expect(c.get('other', 5)).toBe(5);
  });

  it('builds table keys', () => {
    expect(tableKey('S2K', 'Customer')).toBe('s2k.customer');
    expect(tableKey('S2K', 'Customer', true)).toBe('customer');
  });
});
