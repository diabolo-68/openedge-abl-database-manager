// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import type { FromWebview, InitMessage } from '../../src/data/messages';
import { EMPTY_LAYOUT } from '../../src/data/messages';
import { applyHints, databaseColor, panelTitle } from '../../src/data/panelTitle';
import { LayoutStore, MemoryStore } from '../../src/state/stores';
import type { FieldInfo } from '../../src/schema/types';
import { TableView } from '../../webview/tableView';

describe('panel title template', () => {
  it('expands tags', () => {
    expect(panelTitle('<TABLE> · <DB>', { table: 'Customer', db: 's2k' })).toBe('Customer · s2k');
    expect(panelTitle('[<PROFILE>] <PROJECT>: <DB>.<TABLE> <X>', { table: 'T', db: 'd', project: 'p', profile: 'prod' })).toBe('[prod] p: d.T <X>');
    expect(panelTitle('', { table: 'T', db: 'd' })).toBe('T · d');
    expect(panelTitle('<LABEL>', { table: 'T', db: 'd', label: 'Customers' })).toBe('Customers');
  });
});

describe('database colours', () => {
  it('accepts CSS colours only, case-insensitive database names', () => {
    expect(databaseColor({ PROD: '#d32f2f' }, 'prod')).toBe('#d32f2f');
    expect(databaseColor({ a: 'rgb(1, 2, 3)' }, 'a')).toBe('rgb(1, 2, 3)');
    expect(databaseColor({ a: 'red' }, 'a')).toBe('red');
    expect(databaseColor({ a: 'red; background: url(x)' }, 'a')).toBeUndefined();
    expect(databaseColor(undefined, 'a')).toBeUndefined();
  });
});

describe('hook hints', () => {
  it('hides fields only without a saved layout, collects initial filters', () => {
    const hints = { Comments: { show: false }, Country: { show: true, filter: 'USA' } };
    expect(applyHints(hints, { hidden: ['Phone'], order: [] }, false)).toEqual({ hidden: ['Phone', 'Comments'], filters: { Country: 'USA' } });
    expect(applyHints(hints, { hidden: [], order: [] }, true)).toEqual({ hidden: [], filters: { Country: 'USA' } });
  });

  it('knows whether a layout was saved', async () => {
    const l = new LayoutStore(new MemoryStore());
    expect(l.has('s2k', 'Customer')).toBe(false);
    await l.set('s2k', 'Customer', EMPTY_LAYOUT);
    expect(l.has('s2k', 'CUSTOMER')).toBe(true);
  });
});

describe('webview: initial filters and accent', () => {
  const init = (extra: Partial<InitMessage>): InitMessage => ({
    type: 'init',
    db: 's2k',
    table: 'Customer',
    title: 's2k.Customer',
    fields: [{ name: 'Country', type: 'character', extent: 0, format: 'x(20)', label: 'Country', columnLabel: 'Country' } as FieldInfo],
    indexes: [],
    layout: EMPTY_LAYOUT,
    history: [],
    where: '',
    readOnly: false,
    batchSize: 10,
    autoRun: true,
    inlineEdit: false,
    ...extra,
  });

  it('applies GetFilterValue filters and the database accent colour', () => {
    const sent: FromWebview[] = [];
    document.body.innerHTML = '<div id="app"></div>';
    const v = new TableView(document.getElementById('app')!, { postMessage: (m) => sent.push(m), getState: () => undefined, setState: () => undefined });
    v.receive(init({ filters: { Country: 'USA' }, accent: '#d32f2f' }));
    expect(sent[0]).toEqual({ type: 'run', where: '', filters: { Country: 'USA' }, sort: [] });
    expect(document.querySelector<HTMLInputElement>('input.filter')!.value).toBe('USA');
    const app = document.getElementById('app')!;
    expect(app.classList.contains('accent')).toBe(true);
    expect(app.style.getPropertyValue('--dd-accent')).toBe('#d32f2f');
  });

  it('keeps the filters restored from the webview state', () => {
    const sent: FromWebview[] = [];
    document.body.innerHTML = '<div id="app"></div>';
    const v = new TableView(document.getElementById('app')!, { postMessage: (m) => sent.push(m), getState: () => ({ where: '', filters: { Country: 'Finland' }, sort: [] }), setState: () => undefined });
    v.receive(init({ filters: { Country: 'USA' } }));
    expect(sent[0]).toMatchObject({ filters: { Country: 'Finland' } });
  });
});
