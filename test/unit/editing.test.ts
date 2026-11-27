// @vitest-environment jsdom
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { writeBackup } from '../../src/data/backup';
import { InputError, MULTIPLE, cloneValues, commonValues, fieldKeys, originalFor, parseInput, valueOf } from '../../src/data/editLogic';
import type { EditorInit, FromEditor, FromWebview, InitMessage } from '../../src/data/messages';
import { EMPTY_LAYOUT } from '../../src/data/messages';
import type { QueryColumn, QueryRow } from '../../src/query/types';
import type { FieldInfo } from '../../src/schema/types';
import { EditorView } from '../../webview/editorView';
import { TableView } from '../../webview/tableView';

const F = (name: string, type: string, extra: Partial<FieldInfo> = {}): FieldInfo =>
  ({ name, type, extent: 0, format: 'x(8)', label: name, columnLabel: name, mandatory: false, initial: '', order: 1, description: '', help: '', caseSensitive: false, ...extra }) as FieldInfo;

const FIELDS = [F('CustNum', 'integer', { mandatory: true }), F('Name', 'character'), F('Active', 'logical'), F('Since', 'date'), F('Quota', 'decimal', { extent: 3 }), F('Photo', 'blob')];

describe('edit logic', () => {
  it('expands extent keys and reads element values', () => {
    expect(fieldKeys(FIELDS[4])).toEqual(['Quota[1]', 'Quota[2]', 'Quota[3]']);
    expect(valueOf({ Quota: [1, 2, 3] }, 'Quota[2]')).toBe(2);
    expect(valueOf({ Name: 'x' }, 'Name')).toBe('x');
  });

  it('finds common values over several records', () => {
    const c = commonValues(
      [
        { rowid: 'a', values: { CustNum: 1, Name: 'x', Active: true, Since: null, Quota: [1, 2, 3] } },
        { rowid: 'b', values: { CustNum: 2, Name: 'x', Active: true, Since: null, Quota: [1, 9, 3] } },
      ],
      FIELDS,
    );
    expect(c.get('CustNum')).toBe(MULTIPLE);
    expect(c.get('Name')).toBe('x');
    expect(c.get('Since')).toBeNull();
    expect(c.get('Quota[1]')).toBe(1);
    expect(c.get('Quota[2]')).toBe(MULTIPLE);
  });

  it('collects the original values of changed keys', () => {
    expect(originalFor({ rowid: 'a', values: { Name: 'x', Quota: [1, 2, 3] } }, { Name: 'y', 'Quota[3]': 5, Missing: 1 })).toEqual({ Name: 'x', 'Quota[3]': 3, Missing: null });
  });

  it('parses typed input', () => {
    expect(parseInput('integer', ' 42 ')).toBe(42);
    expect(parseInput('decimal', '1,5')).toBe(1.5);
    expect(parseInput('logical', 'YES')).toBe(true);
    expect(parseInput('logical', '?')).toBeNull();
    expect(parseInput('date', '2024-2-3')).toBe('2024-02-03');
    expect(parseInput('date', '03.02.2024')).toBe('2024-02-03');
    expect(parseInput('datetime-tz', '2024-01-02 10:11')).toBe('2024-01-02T10:11');
    expect(parseInput('datetime', '2024-01-02')).toBe('2024-01-02T00:00:00');
    expect(parseInput('character', '?')).toBeNull();
    expect(parseInput('character', ' a ')).toBe(' a ');
    expect(parseInput('integer', '')).toBeNull();
    expect(() => parseInput('integer', '1.5', 'CustNum')).toThrow(InputError);
    expect(() => parseInput('integer', '99999999999', 'X')).toThrow(/out of range/);
    expect(() => parseInput('integer', '', 'CustNum', true)).toThrow(/mandatory/);
    expect(() => parseInput('date', '2024-13-01', 'D')).toThrow(/not a date/);
  });

  it('builds clone values without LOBs, overlaid with the changes', () => {
    const v = cloneValues({ rowid: 'a', values: { CustNum: 1, Name: 'x', Photo: null, Quota: [1, 2, 3] } }, FIELDS, { CustNum: 2, 'Quota[2]': 7 });
    expect(v).toEqual({ CustNum: 2, Name: 'x', Quota: [1, 7, 3] });
  });
});

describe('backups', () => {
  it('writes a JSON backup per action with a unique name', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ddbak-'));
    const now = new Date(2024, 0, 2, 3, 4, 5, 6);
    const a = writeBackup(dir, 's2k', 'Customer', 'delete', [{ rowid: '0x1', values: { CustNum: 1 } }], now);
    const b = writeBackup(dir, 's2k', 'Customer', 'delete', [], now);
    expect(path.basename(a)).toBe('s2k.Customer.20240102-030405-006.delete.json');
    expect(a).not.toBe(b);
    const content = JSON.parse(fs.readFileSync(a, 'utf8'));
    expect(content).toMatchObject({ db: 's2k', table: 'Customer', action: 'delete', records: [{ rowid: '0x1', values: { CustNum: 1 } }] });
  });
});

describe('record editor webview', () => {
  let sent: FromEditor[];
  let view: EditorView;
  const init = (extra: Partial<EditorInit> = {}): EditorInit => ({
    type: 'editorInit',
    mode: 'edit',
    db: 's2k',
    table: 'Customer',
    title: 'Edit Customer',
    fields: FIELDS,
    records: [{ rowid: '0x1', values: { CustNum: 1, Name: 'Lift', Active: true, Since: '2020-01-31', Quota: [1, 2, 3], Photo: null } }],
    readOnly: false,
    disableTriggers: false,
    ...extra,
  });

  beforeEach(() => {
    sent = [];
    document.body.innerHTML = '<div id="app" data-view="editor"></div>';
    view = new EditorView(document.getElementById('app')!, { postMessage: (m) => sent.push(m) });
  });

  const input = (key: string) => document.getElementById(`f_${key}`) as HTMLInputElement;
  const type = (key: string, value: string) => {
    const el = input(key);
    el.value = value;
    el.dispatchEvent(new Event('input'));
  };

  it('renders typed inputs with the current values', () => {
    view.receive(init());
    expect(input('Name').value).toBe('Lift');
    expect(input('CustNum').value).toBe('1');
    expect((document.getElementById('f_Active') as unknown as HTMLSelectElement).value).toBe('yes');
    expect(input('Since').type).toBe('date');
    expect(input('Since').value).toBe('2020-01-31');
    expect(input('Quota[2]').value).toBe('2');
    expect(input('Photo').disabled).toBe(true);
  });

  it('sends only the changed fields, typed', () => {
    view.receive(init());
    type('Name', 'Lift Tours');
    type('Quota[3]', '9.5');
    (document.getElementById('save') as HTMLButtonElement).click();
    expect(sent.pop()).toEqual({ type: 'save', changes: { Name: 'Lift Tours', 'Quota[3]': 9.5 }, disableTriggers: false });
  });

  it('validates input before sending', () => {
    view.receive(init());
    type('CustNum', 'abc');
    view.save();
    expect(sent).toEqual([]);
    expect(document.getElementById('error')!.textContent).toMatch(/not an integer/);
    expect(input('CustNum').classList.contains('invalid')).toBe(true);
  });

  it('shows multiple values for multi-record edits', () => {
    view.receive(init({ records: [init().records[0], { rowid: '0x2', values: { ...init().records[0].values, Name: 'Other' } }] }));
    expect(input('Name').value).toBe('');
    expect(input('Name').placeholder).toBe('‹multiple values›');
    expect(input('CustNum').value).toBe('1');
  });

  it('is read-only in view mode', () => {
    view.receive(init({ mode: 'view', readOnly: true }));
    expect(input('Name').disabled).toBe(true);
    view.save();
    expect(sent).toEqual([]);
  });

  it('saves with Ctrl+S, cancels with Escape and passes the trigger option', () => {
    view.receive(init());
    (document.getElementById('disableTriggers') as HTMLInputElement).checked = true;
    type('Name', 'x');
    document.getElementById('app')!.dispatchEvent(new KeyboardEvent('keydown', { key: 's', ctrlKey: true, bubbles: true }));
    expect(sent.pop()).toMatchObject({ type: 'save', disableTriggers: true });
    document.getElementById('app')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(sent.pop()).toEqual({ type: 'cancel' });
  });

  it('shows backend errors on the failing field', () => {
    view.receive(init());
    view.receive({ type: 'error', message: 'Name: too long', field: 'Name' });
    expect(input('Name').classList.contains('invalid')).toBe(true);
  });
});

describe('grid row actions', () => {
  let sent: FromWebview[];
  let view: TableView;
  const columns: QueryColumn[] = [
    { key: 'CustNum', field: 'CustNum', index: 0, type: 'integer', format: '>>9', label: '' },
    { key: 'Name', field: 'Name', index: 0, type: 'character', format: 'x(8)', label: '' },
  ];
  const row = (i: number, name = `n${i}`): QueryRow => ({ r: `0x${i}`, i, v: [i, name], d: [String(i), name] });
  const initMsg = (extra: Partial<InitMessage> = {}): InitMessage => ({
    type: 'init',
    db: 's2k',
    table: 'Customer',
    title: 's2k.Customer',
    fields: [F('CustNum', 'integer'), F('Name', 'character')],
    indexes: [],
    layout: EMPTY_LAYOUT,
    history: [],
    where: '',
    readOnly: false,
    batchSize: 50,
    autoRun: false,
    inlineEdit: false,
    ...extra,
  });

  beforeEach(() => {
    sent = [];
    document.body.innerHTML = '<div id="app"></div>';
    view = new TableView(document.getElementById('app')!, { postMessage: (m) => sent.push(m), getState: () => undefined, setState: () => undefined });
  });

  const grid = () => document.getElementById('grid')!;
  const key = (k: string, opts: KeyboardEventInit = {}) => grid().dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, ...opts }));

  it('posts edit / add / clone / delete actions from the keyboard', () => {
    view.receive(initMsg());
    view.receive({ type: 'result', columns, rows: [row(1), row(2)], append: false, done: true, ms: 1, query: '' });
    view.selection.click(1, false, false);
    key('Enter');
    expect(sent.pop()).toEqual({ type: 'action', action: 'edit', rowids: ['0x2'] });
    key('Insert');
    expect(sent.pop()).toEqual({ type: 'action', action: 'add', rowids: [] });
    key('Insert', { shiftKey: true });
    expect(sent.pop()).toEqual({ type: 'action', action: 'clone', rowids: ['0x2'] });
    key('Delete');
    expect(sent.pop()).toEqual({ type: 'action', action: 'delete', rowids: ['0x2'] });
  });

  it('only allows viewing when read-only', () => {
    view.receive(initMsg({ readOnly: true }));
    view.receive({ type: 'result', columns, rows: [row(1)], append: false, done: true, ms: 1, query: '' });
    view.selection.click(0, false, false);
    key('Delete');
    key('Insert');
    expect(sent).toEqual([]);
    key('Enter');
    expect(sent.pop()).toEqual({ type: 'action', action: 'view', rowids: ['0x1'] });
    expect(document.getElementById('app')!.classList.contains('readonly')).toBe(true);
  });

  it('opens the editor on double click, or an inline editor when enabled', () => {
    view.receive(initMsg());
    view.receive({ type: 'result', columns, rows: [row(1)], append: false, done: true, ms: 1, query: '' });
    document.querySelectorAll('tbody td')[1].dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    expect(sent.pop()).toEqual({ type: 'action', action: 'edit', rowids: ['0x1'] });

    view.receive(initMsg({ inlineEdit: true }));
    view.receive({ type: 'result', columns, rows: [row(1)], append: false, done: true, ms: 1, query: '' });
    const td = document.querySelectorAll('tbody td')[1] as HTMLTableCellElement;
    td.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    const input = td.querySelector('input')!;
    expect(input.value).toBe('n1');
    input.value = 'new';
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect(sent.pop()).toEqual({ type: 'inlineEdit', rowid: '0x1', key: 'Name', value: 'new', original: 'n1' });
  });

  it('applies row changes in place', () => {
    view.receive(initMsg());
    view.receive({ type: 'result', columns, rows: [row(1), row(2), row(3)], append: false, done: true, ms: 1, query: '' });
    view.receive({ type: 'rowsChanged', updated: [row(2, 'changed')], added: [row(9)], removed: ['0x3'] });
    expect(view.rows.map((r) => r.r)).toEqual(['0x9', '0x1', '0x2']);
    expect(view.rows[2].v[1]).toBe('changed');
    expect(view.selectedRowids()).toEqual(['0x9']);
    expect(document.querySelectorAll('tbody tr')).toHaveLength(3);
  });
});
