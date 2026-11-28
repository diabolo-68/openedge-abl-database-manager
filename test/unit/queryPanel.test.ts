// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FromWebview, InitMessage } from '../../src/data/messages';
import { EMPTY_LAYOUT } from '../../src/data/messages';
import type { QueryColumn, QueryRow } from '../../src/query/types';
import { MemoryStore, ViewStore } from '../../src/state/stores';
import { ABL_OPERATORS, applyCompletion, completionContext, completions } from '../../webview/completion';
import { rawText } from '../../webview/gridModel';
import { TableView } from '../../webview/tableView';

const fields = [
  { name: 'CustNum', type: 'integer', extent: 0, format: '>>>>9', label: 'Cust Num', columnLabel: 'Cust Num' },
  { name: 'Name', type: 'character', extent: 0, format: 'x(30)', label: 'Name', columnLabel: 'Name' },
  { name: 'Country', type: 'character', extent: 0, format: 'x(20)', label: 'Country', columnLabel: 'Country' },
  { name: 'Discount', type: 'integer', extent: 0, format: '>>9%', label: 'Discount', columnLabel: 'Discount' },
  { name: 'Active', type: 'logical', extent: 0, format: 'yes/no', label: 'Active', columnLabel: 'Active' },
  { name: 'Since', type: 'date', extent: 0, format: '99/99/9999', label: 'Since', columnLabel: 'Since' },
] as InitMessage['fields'];

describe('query completion', () => {
  it('finds the word at the caret, not inside a string', () => {
    expect(completionContext('country = "USA" and cu', 22)).toEqual({ prefix: 'cu', start: 20 });
    expect(completionContext('name begins "cu', 15)).toBeUndefined();
    expect(completionContext("name = 'a' and ", 15)).toEqual({ prefix: '', start: 15 });
    expect(completionContext('use-ind', 7)).toEqual({ prefix: 'use-ind', start: 0 });
  });

  it('proposes fields first (prefix before contains), then keywords', () => {
    const labels = completions('n', fields).map((c) => c.label);
    expect(labels.slice(0, 2)).toEqual(['Name', 'CustNum']);
    expect(labels).toContain('Country'); // contains an "n"
    expect(labels).toContain('not');
    expect(labels.indexOf('not')).toBeGreaterThan(labels.indexOf('Country'));
    expect(completions('cu', fields).map((c) => c.label)).toEqual(['CustNum']);
    expect(completions('beg', fields).map((c) => [c.label, c.kind])).toEqual([['begins', 'keyword']]);
  });

  it('offers operators without a prefix and skips a word that is already complete', () => {
    const all = completions('', fields, 200).map((c) => c.label);
    for (const o of ABL_OPERATORS) expect(all).toContain(o);
    expect(completions('name', fields).map((c) => c.label)).not.toContain('Name');
  });

  it('replaces the word and adds a space', () => {
    const ctx = completionContext('cu > 5', 2)!;
    expect(applyCompletion('cu > 5', ctx, 2, 'CustNum')).toEqual({ text: 'CustNum > 5', caret: 7 });
    const end = completionContext('country = "x" an', 16)!;
    expect(applyCompletion('country = "x" an', end, 16, 'and')).toEqual({ text: 'country = "x" and ', caret: 18 });
  });
});

describe('raw values', () => {
  it('shows numbers, ISO dates, true/false and ? for unknown', () => {
    expect(rawText(1234.5)).toBe('1234.5');
    expect(rawText('2026-11-28')).toBe('2026-11-28');
    expect(rawText(true)).toBe('true');
    expect(rawText(false)).toBe('false');
    expect(rawText(null)).toBe('?');
  });
});

describe('named views store', () => {
  it('saves, lists, reads and removes views per table', async () => {
    const s = new ViewStore(new MemoryStore());
    await s.save('s2k', 'Customer', ' short ', { ...EMPTY_LAYOUT, hidden: ['Phone'] });
    await s.save('s2k', 'Customer', 'all', EMPTY_LAYOUT);
    expect(s.names('S2K', 'customer')).toEqual(['all', 'short']);
    expect(s.get('s2k', 'Customer', 'short')?.hidden).toEqual(['Phone']);
    expect(s.names('s2k', 'Order')).toEqual([]);
    await s.remove('s2k', 'Customer', 'short');
    expect(s.names('s2k', 'Customer')).toEqual(['all']);
    await expect(s.save('s2k', 'Customer', ' ', EMPTY_LAYOUT)).rejects.toThrow(/empty/);
  });
});

describe('query panel in the webview', () => {
  let sent: FromWebview[];
  let state: unknown;
  let view: TableView;
  const host = { postMessage: (m: FromWebview) => sent.push(m), getState: () => state, setState: (s: unknown) => (state = s) };
  const init = (extra: Partial<InitMessage> = {}): InitMessage => ({
    type: 'init',
    db: 's2k',
    table: 'Customer',
    title: 's2k.Customer',
    fields,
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
  const key = (el: Element, k: string, opts: KeyboardEventInit = {}) => el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...opts }));
  const query = () => document.getElementById('query') as HTMLTextAreaElement;
  const options = () => [...document.querySelectorAll('#completions li .label')].map((e) => e.textContent);

  beforeEach(() => {
    sent = [];
    state = undefined;
    document.body.innerHTML = '<div id="app"></div>';
    view = new TableView(document.getElementById('app')!, host);
  });
  afterEach(() => vi.useRealTimers());

  it('completes field names with Ctrl+Space, arrows and Enter', () => {
    view.receive(init());
    const q = query();
    q.value = 'co';
    q.setSelectionRange(2, 2);
    key(q, ' ', { ctrlKey: true });
    expect((document.getElementById('completions') as HTMLElement).hidden).toBe(false);
    expect(options()[0]).toBe('Country');
    // typing refreshes the list
    q.value = 'cou';
    q.setSelectionRange(3, 3);
    q.dispatchEvent(new Event('input'));
    expect(options()).toEqual(['Country', 'Discount']); // begins with, then contains
    key(q, 'Enter');
    expect(q.value).toBe('Country ');
    expect((document.getElementById('completions') as HTMLElement).hidden).toBe(true);
    expect(sent.filter((m) => m.type === 'run')).toEqual([]); // Enter accepted the completion, it did not run
  });

  it('moves in the list, closes on Escape, and lets Enter run when closed', () => {
    view.receive(init());
    const q = query();
    q.value = 'Name = "x" and ';
    q.setSelectionRange(q.value.length, q.value.length);
    key(q, ' ', { ctrlKey: true });
    key(q, 'ArrowDown');
    expect(document.querySelector('#completions li.active .label')?.textContent).toBe(options()[1]);
    key(q, 'Escape');
    expect((document.getElementById('completions') as HTMLElement).hidden).toBe(true);
    key(q, 'Enter');
    expect(sent.at(-1)).toMatchObject({ type: 'run', where: 'Name = "x" and ' });
  });

  it('toggles between formatted and raw values', () => {
    view.receive(init());
    const row: QueryRow = { r: '0x1', i: 1, v: [1, 'Lift', 'USA', 35, true, '2026-11-28'], d: ['1', 'Lift', 'USA', '35%', 'yes', '28/11/2026'] };
    const columns: QueryColumn[] = fields.map((f) => ({ key: f.name, field: f.name, index: 0, type: f.type, format: f.format, label: f.label }));
    view.receive({ type: 'result', columns, rows: [row, { ...row, r: '0x2', v: [2, null, 'X', 0, false, null], d: ['2', '', 'X', '0%', 'no', ''] }], append: false, done: true, ms: 1, query: '' });
    const cells = (i: number) => [...document.querySelectorAll(`tr[data-i="${i}"] td`)].map((td) => td.textContent);
    expect(cells(0)).toEqual(['1', 'Lift', 'USA', '35%', 'yes', '28/11/2026']);
    (document.getElementById('raw') as HTMLButtonElement).click();
    expect(cells(0)).toEqual(['1', 'Lift', 'USA', '35', 'true', '2026-11-28']);
    expect(cells(1)).toEqual(['2', '?', 'X', '0', 'false', '?']);
    expect(document.getElementById('raw')?.getAttribute('aria-pressed')).toBe('true');
    expect((state as { raw: boolean }).raw).toBe(true);
    // remembered when the webview is restored
    document.body.innerHTML = '<div id="app"></div>';
    const restored = new TableView(document.getElementById('app')!, host);
    expect(restored.raw).toBe(true);
  });

  it('runs the filters while typing when enabled', () => {
    vi.useFakeTimers();
    view.receive(init({ filterDelay: 300 }));
    const input = document.querySelector<HTMLInputElement>('input.filter[data-key="Country"]')!;
    input.value = 'U';
    input.dispatchEvent(new Event('input'));
    input.value = 'US';
    input.dispatchEvent(new Event('input'));
    vi.advanceTimersByTime(200);
    expect(sent.filter((m) => m.type === 'run')).toHaveLength(0);
    vi.advanceTimersByTime(150);
    expect(sent.filter((m) => m.type === 'run')).toEqual([{ type: 'run', where: '', filters: { Country: 'US' }, sort: [] }]);
    // Enter runs at once and cancels the pending timer
    input.value = 'USA';
    input.dispatchEvent(new Event('input'));
    key(input, 'Enter');
    vi.advanceTimersByTime(1000);
    expect(sent.filter((m) => m.type === 'run')).toHaveLength(2);
  });

  it('only runs the filters on Enter when filter as you type is off', () => {
    vi.useFakeTimers();
    view.receive(init());
    const input = document.querySelector<HTMLInputElement>('input.filter[data-key="Country"]')!;
    input.value = 'US';
    input.dispatchEvent(new Event('input'));
    vi.advanceTimersByTime(5000);
    expect(sent.filter((m) => m.type === 'run')).toHaveLength(0);
  });

  it('asks the extension for the views and shows the applied one', () => {
    view.receive(init());
    (document.getElementById('views') as HTMLButtonElement).click();
    expect(sent.at(-1)).toEqual({ type: 'action', action: 'views', rowids: [] });
    view.receive({ type: 'layout', layout: { ...EMPTY_LAYOUT, hidden: ['Name'] }, view: 'short' });
    expect(document.getElementById('views')?.textContent).toBe('View: short');
    expect([...document.querySelectorAll('tr.labels th .label')].map((e) => e.textContent)).not.toContain('Name');
    // changing the columns leaves the view
    view.updateLayout({ ...view.layout, hidden: [] });
    expect(document.getElementById('views')?.textContent).toBe('Views');
  });
});
