// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';
import type { FromWebview, InitMessage } from '../../src/data/messages';
import { EMPTY_LAYOUT } from '../../src/data/messages';
import type { QueryColumn, QueryRow } from '../../src/query/types';
import { TableView } from '../../webview/tableView';

const fields = [
  { name: 'CustNum', type: 'integer', extent: 0, format: '>>>>9', label: 'Cust Num', columnLabel: 'Cust Num' },
  { name: 'Name', type: 'character', extent: 0, format: 'x(30)', label: 'Name', columnLabel: 'Name' },
  { name: 'Balance', type: 'decimal', extent: 0, format: '->,>>>,>>9.99', label: 'Balance', columnLabel: 'Balance' },
] as InitMessage['fields'];

const columns: QueryColumn[] = fields.map((f) => ({ key: f.name, field: f.name, index: 0, type: f.type, format: f.format, label: f.columnLabel }));
const rows = (n: number, start = 0): QueryRow[] =>
  Array.from({ length: n }, (_, k) => {
    const i = start + k;
    return { r: `0x${i}`, i, v: [i, `name ${i}`, i * 10], d: [String(i), `name ${i}`, `${i * 10}.00`] };
  });

function initMsg(extra: Partial<InitMessage> = {}): InitMessage {
  return {
    type: 'init',
    db: 's2k',
    table: 'Customer',
    title: 's2k.Customer',
    fields,
    indexes: [],
    layout: EMPTY_LAYOUT,
    history: ['custnum > 1', 'name begins "a"'],
    where: '',
    readOnly: false,
    batchSize: 50,
    autoRun: false,
    inlineEdit: false,
    ...extra,
  };
}

describe('table webview', () => {
  let sent: FromWebview[];
  let state: unknown;
  let view: TableView;
  const host = {
    postMessage: (m: FromWebview) => sent.push(m),
    getState: () => state,
    setState: (s: unknown) => (state = s),
  };

  beforeEach(() => {
    sent = [];
    state = undefined;
    document.body.innerHTML = '<div id="app"></div>';
    view = new TableView(document.getElementById('app')!, host);
  });

  const key = (el: Element, k: string, opts: KeyboardEventInit = {}) => el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, ...opts }));

  it('renders headers and filter inputs from the schema on init', () => {
    view.receive(initMsg());
    const labels = [...document.querySelectorAll('tr.labels th .label')].map((e) => e.textContent);
    expect(labels).toEqual(['Cust Num', 'Name', 'Balance']);
    expect(document.querySelectorAll('input.filter')).toHaveLength(3);
    expect(sent).toEqual([]);
  });

  it('auto-runs the query when asked', () => {
    view.receive(initMsg({ autoRun: true, where: 'custnum > 5' }));
    expect(sent[0]).toEqual({ type: 'run', where: 'custnum > 5', filters: {}, sort: [] });
  });

  it('renders results and appends further batches', () => {
    view.receive(initMsg());
    view.receive({ type: 'result', columns, rows: rows(3), append: false, done: false, ms: 5, query: 'q' });
    expect(document.querySelectorAll('tbody tr')).toHaveLength(3);
    view.receive({ type: 'busy', busy: false });
    view.receive({ type: 'result', columns, rows: rows(2, 3), append: true, done: true, ms: 1, query: '' });
    expect(document.querySelectorAll('tbody tr')).toHaveLength(5);
    expect(document.getElementById('status')!.textContent).toMatch(/^5 records/);
    expect(document.querySelector('tbody tr td.num')).not.toBeNull();
  });

  it('shows "No records" for an empty result', () => {
    view.receive(initMsg());
    view.receive({ type: 'result', columns, rows: [], append: false, done: true, ms: 1, query: 'q' });
    expect(document.querySelector('tbody tr.empty')?.textContent).toBe('No records');
  });

  it('runs on Enter in the query editor and sends filters and sort', () => {
    view.receive(initMsg());
    const filter = document.querySelector<HTMLInputElement>('input.filter[data-key="Name"]')!;
    filter.value = 'smi';
    filter.dispatchEvent(new Event('input'));
    expect(filter.classList.contains('active')).toBe(true);
    document.querySelector<HTMLElement>('th[data-key="CustNum"] .label')!.click();
    const last = sent[sent.length - 1];
    expect(last).toEqual({ type: 'run', where: '', filters: { Name: 'smi' }, sort: [{ field: 'CustNum', desc: false }] });
    const q = document.getElementById('query') as HTMLTextAreaElement;
    q.value = 'balance > 0';
    key(q, 'Enter');
    expect(sent[sent.length - 1]).toMatchObject({ type: 'run', where: 'balance > 0' });
    expect(document.querySelector('th[data-key="CustNum"]')!.getAttribute('aria-sort')).toBe('ascending');
  });

  it('keeps a long query on one line until the editor is expanded', () => {
    view.receive(initMsg());
    const q = document.getElementById('query') as HTMLTextAreaElement;
    expect(q.getAttribute('wrap')).toBe('off');
    expect(q.rows).toBe(1);
    view.toggleExpand(true);
    expect(q.wrap).toBe('soft');
    expect(q.rows).toBe(6);
    view.toggleExpand(false);
    expect(q.wrap).toBe('off');
  });

  it('navigates the query history with the arrow keys', () => {
    view.receive(initMsg());
    const q = document.getElementById('query') as HTMLTextAreaElement;
    q.value = 'draft';
    key(q, 'ArrowUp');
    expect(q.value).toBe('custnum > 1');
    key(q, 'ArrowUp');
    expect(q.value).toBe('name begins "a"');
    key(q, 'ArrowDown');
    key(q, 'ArrowDown');
    expect(q.value).toBe('draft');
  });

  it('selects rows, copies them and shows aggregates', () => {
    view.receive(initMsg());
    view.receive({ type: 'result', columns, rows: rows(4), append: false, done: true, ms: 1, query: 'q' });
    const trs = document.querySelectorAll<HTMLTableRowElement>('tbody tr');
    trs[1].dispatchEvent(new MouseEvent('click', { bubbles: true }));
    trs[3].dispatchEvent(new MouseEvent('click', { bubbles: true, shiftKey: true }));
    expect(view.selection.indexes()).toEqual([1, 2, 3]);
    expect(trs[2].classList.contains('selected')).toBe(true);
    expect(document.getElementById('selection')!.textContent).toBe('3 selected  ·  CustNum: Σ 6 · min 1 · max 3 · avg 2');
    key(document.getElementById('grid')!, 'c', { ctrlKey: true });
    expect(sent[sent.length - 1]).toEqual({ type: 'copy', text: 'CustNum\tName\tBalance\n1\tname 1\t10\n2\tname 2\t20\n3\tname 3\t30' });
    key(document.getElementById('grid')!, 'a', { ctrlKey: true });
    expect(view.selection.size).toBe(4);
    expect(view.selectedRowids()).toEqual(['0x0', '0x1', '0x2', '0x3']);
  });

  it('clears query and filters with Shift+Del', () => {
    view.receive(initMsg());
    const q = document.getElementById('query') as HTMLTextAreaElement;
    q.value = 'x = 1';
    view.setFilter('Name', 'a');
    key(q, 'Delete', { shiftKey: true });
    expect(q.value).toBe('');
    expect(sent[sent.length - 1]).toEqual({ type: 'run', where: '', filters: {}, sort: [] });
  });

  it('inserts text from the tree at the caret', () => {
    view.receive(initMsg());
    const q = document.getElementById('query') as HTMLTextAreaElement;
    q.value = 'x = 1 and';
    q.setSelectionRange(q.value.length, q.value.length);
    view.receive({ type: 'insert', text: 'CustNum' });
    expect(q.value).toBe('x = 1 and CustNum ');
  });

  it('hides a column from the columns panel and posts the layout', () => {
    view.receive(initMsg());
    view.receive({ type: 'result', columns, rows: rows(1), append: false, done: true, ms: 1, query: 'q' });
    document.getElementById('columns')!.click();
    const box = document.querySelector<HTMLInputElement>('#columnsPanel li[data-field="Name"] input[type=checkbox]')!;
    box.checked = false;
    box.dispatchEvent(new Event('change'));
    expect(sent[sent.length - 1]).toEqual({ type: 'layout', layout: { ...EMPTY_LAYOUT, hidden: ['Name'] } });
    expect([...document.querySelectorAll('tr.labels th')].map((t) => t.getAttribute('data-key'))).toEqual(['CustNum', 'Balance']);
    expect(document.querySelectorAll('tbody tr')[0].children).toHaveLength(2);
  });

  it('shows errors and marks the failing filter', () => {
    view.receive(initMsg());
    view.receive({ type: 'result', columns, rows: [], append: false, done: true, ms: 1, query: 'q' });
    view.receive({ type: 'error', message: "'x' is not a number", field: 'CustNum' });
    expect(document.getElementById('error')!.hidden).toBe(false);
    expect(document.querySelector('input.filter[data-key="CustNum"]')!.classList.contains('invalid')).toBe(true);
  });

  it('persists the query, filters and sort in the webview state', () => {
    view.receive(initMsg());
    (document.getElementById('query') as HTMLTextAreaElement).value = 'a = 1';
    view.setFilter('Name', 'x');
    view.run();
    document.body.innerHTML = '<div id="app"></div>';
    const v2 = new TableView(document.getElementById('app')!, host);
    expect((document.getElementById('query') as HTMLTextAreaElement).value).toBe('a = 1');
    expect(v2.filters).toEqual({ Name: 'x' });
  });
});
