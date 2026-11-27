// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';
import { sniffExtension } from '../../src/data/lob';
import type { FromWebview, InitMessage } from '../../src/data/messages';
import { EMPTY_LAYOUT } from '../../src/data/messages';
import type { QueryColumn, QueryRow } from '../../src/query/types';
import type { FieldInfo } from '../../src/schema/types';
import { TableView } from '../../webview/tableView';

describe('LOB file types', () => {
  it('recognises common binary signatures', () => {
    expect(sniffExtension(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0]), 'blob')).toBe('png');
    expect(sniffExtension(Buffer.from([0xff, 0xd8, 0xff, 0xe0]), 'blob')).toBe('jpg');
    expect(sniffExtension(Buffer.from('%PDF-1.7'), 'blob')).toBe('pdf');
    expect(sniffExtension(Buffer.from('PK\u0003\u0004'), 'blob')).toBe('zip');
    expect(sniffExtension(Buffer.from([1, 2, 3]), 'blob')).toBe('bin');
  });
  it('recognises JSON / XML text', () => {
    expect(sniffExtension(Buffer.from('  {"a":1}'), 'clob')).toBe('json');
    expect(sniffExtension(Buffer.from('<?xml'), 'clob')).toBe('xml');
    expect(sniffExtension(Buffer.from('hello'), 'clob')).toBe('txt');
  });
});

describe('grid keyboard navigation (accessibility)', () => {
  let sent: FromWebview[];
  let view: TableView;
  const columns: QueryColumn[] = [{ key: 'N', field: 'N', index: 0, type: 'integer', format: '>9', label: '' }];
  const rows: QueryRow[] = Array.from({ length: 30 }, (_, i) => ({ r: `0x${i}`, i, v: [i], d: [String(i)] }));
  const init: InitMessage = {
    type: 'init',
    db: 'd',
    table: 't',
    title: 'd.t',
    fields: [{ name: 'N', type: 'integer', extent: 0, format: '>9', label: '', columnLabel: '' } as FieldInfo],
    indexes: [],
    layout: EMPTY_LAYOUT,
    history: [],
    where: '',
    readOnly: false,
    batchSize: 10,
    autoRun: false,
    inlineEdit: false,
  };

  beforeEach(() => {
    sent = [];
    document.body.innerHTML = '<div id="app"></div>';
    view = new TableView(document.getElementById('app')!, { postMessage: (m) => sent.push(m), getState: () => undefined, setState: () => undefined });
    view.receive(init);
    view.receive({ type: 'result', columns, rows, append: false, done: true, ms: 1, query: '' });
  });

  const key = (k: string, shiftKey = false) => document.getElementById('grid')!.dispatchEvent(new KeyboardEvent('keydown', { key: k, shiftKey, bubbles: true }));

  it('moves the selection with the arrow keys, Home and End', () => {
    key('ArrowDown');
    expect(view.selection.indexes()).toEqual([0]);
    key('ArrowDown');
    key('ArrowDown');
    expect(view.selection.indexes()).toEqual([2]);
    key('ArrowUp');
    expect(view.selection.indexes()).toEqual([1]);
    key('End');
    expect(view.selection.indexes()).toEqual([29]);
    key('Home');
    expect(view.selection.indexes()).toEqual([0]);
    expect(document.querySelector('tr[data-i="0"]')!.getAttribute('aria-selected')).toBe('true');
  });

  it('extends the selection with Shift', () => {
    key('ArrowDown');
    key('ArrowDown', true);
    key('ArrowDown', true);
    expect(view.selection.indexes()).toEqual([0, 1, 2]);
  });

  it('pages with PageDown / PageUp and stays in range', () => {
    key('PageDown');
    expect(view.selection.indexes()[0]).toBeGreaterThan(0);
    key('PageUp');
    key('PageUp');
    expect(view.selection.indexes()).toEqual([0]);
  });
});
