// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import type { FromWebview, InitMessage } from '../../src/data/messages';
import { EMPTY_LAYOUT } from '../../src/data/messages';
import { effectiveTableTypes, fieldTermsOf, filterFields, filterTables, needsSystemTables, tableType } from '../../src/schema/tableFilter';
import type { TableInfo } from '../../src/schema/types';
import { TableView } from '../../webview/tableView';

const t = (name: string, number: number, extra: Partial<TableInfo> = {}): TableInfo => ({
  name,
  label: '',
  description: '',
  dumpName: '',
  hidden: false,
  frozen: false,
  number,
  system: number < 0 || number >= 32768,
  vst: number <= -16385,
  owner: number >= 32768 ? 'SYSPROGRESS' : 'PUB',
  ...extra,
});

const TABLES = [t('Customer', 2), t('Secret', 3, { hidden: true }), t('_File', -1), t('_User', -21), t('_Connect', -16385), t('_Lock', -16400), t('SYSTABLES', 32768, { hidden: true })];
const names = (list: TableInfo[]) => list.map((x) => x.name);

describe('table types', () => {
  it('classifies user, hidden, metaschema, VST and SQL catalog tables', () => {
    expect(TABLES.map(tableType)).toEqual(['user', 'hidden', 'metaschema', 'metaschema', 'vst', 'vst', 'sql']);
  });

  it('filters the tree by the selected types', () => {
    expect(names(filterTables(TABLES, '', { types: ['user'] }))).toEqual(['Customer']);
    expect(names(filterTables(TABLES, '', { types: ['vst'] }))).toEqual(['_Connect', '_Lock']);
    expect(names(filterTables(TABLES, '', { types: ['user', 'sql'] }))).toEqual(['Customer', 'SYSTABLES']);
    expect(names(filterTables(TABLES, '_', { types: ['metaschema', 'vst'] }))).toEqual(['_Connect', '_File', '_Lock', '_User']);
  });

  it('merges the older showHidden / showSystem settings and keeps a stable order', () => {
    expect(effectiveTableTypes(undefined)).toEqual(['user']);
    expect(effectiveTableTypes(['sql', 'user', 'bogus'])).toEqual(['user', 'sql']);
    expect(effectiveTableTypes(['user'], true, true)).toEqual(['user', 'hidden', 'metaschema', 'vst']);
    expect(effectiveTableTypes([])).toEqual([]);
  });

  it('asks the backend for the system tables only when needed', () => {
    expect(needsSystemTables(['user', 'hidden'])).toBe(false);
    expect(needsSystemTables(['user', 'sql'])).toBe(true);
    expect(needsSystemTables(['vst'])).toBe(true);
  });
});

describe('field search', () => {
  const fields = [
    { name: 'CustNum', label: 'Cust Num' },
    { name: 'Name', label: 'Name' },
    { name: 'SalesRep', label: 'Sales Representative' },
    { name: 'Phone', label: 'Telephone' },
  ];

  it('matches names and labels, lists and wildcards', () => {
    expect(filterFields(fields, 'cust').map((f) => f.name)).toEqual(['CustNum']);
    expect(filterFields(fields, 'tele').map((f) => f.name)).toEqual(['Phone']); // by label
    expect(filterFields(fields, 'name, phone').map((f) => f.name)).toEqual(['Name', 'Phone']);
    expect(filterFields(fields, 's*').map((f) => f.name)).toEqual(['SalesRep']);
    expect(filterFields(fields, '')).toHaveLength(4);
  });

  it('takes the field: terms of the table filter', () => {
    expect(fieldTermsOf('cust*, field:salesrep, f:phone')).toBe('salesrep, phone');
    expect(fieldTermsOf('customer')).toBe('');
  });
});

describe('Columns panel filter', () => {
  const ifields = [
    { name: 'CustNum', type: 'integer', extent: 0, format: '>>>>9', label: 'Cust Num', columnLabel: 'Cust Num' },
    { name: 'Name', type: 'character', extent: 0, format: 'x(30)', label: 'Name', columnLabel: 'Name' },
    { name: 'Phone', type: 'character', extent: 0, format: 'x(20)', label: 'Telephone', columnLabel: 'Telephone' },
    { name: 'Fax', type: 'character', extent: 0, format: 'x(20)', label: 'Fax', columnLabel: 'Fax' },
  ] as InitMessage['fields'];

  it('filters the fields and hides / shows only the matching ones', () => {
    const sent: FromWebview[] = [];
    document.body.innerHTML = '<div id="app"></div>';
    const view = new TableView(document.getElementById('app')!, { postMessage: (m) => sent.push(m), getState: () => undefined, setState: () => undefined });
    view.receive({ type: 'init', db: 's2k', table: 'Customer', title: '', fields: ifields, indexes: [], layout: EMPTY_LAYOUT, history: [], where: '', readOnly: false, batchSize: 50, autoRun: false, inlineEdit: false });
    view.toggleColumnsPanel(true);
    const input = document.getElementById('columnsFilter') as HTMLInputElement;
    input.value = 'tele';
    input.dispatchEvent(new Event('input'));
    const shown = () => [...document.querySelectorAll<HTMLLIElement>('#columnsPanel li[data-field]')].filter((li) => !li.hidden).map((li) => li.dataset.field);
    expect(shown()).toEqual(['Phone']); // matched by its label
    input.value = 'a';
    input.dispatchEvent(new Event('input'));
    expect(shown()).toEqual(['Name', 'Fax']);
    (document.getElementById('toggleAll') as HTMLButtonElement).click();
    expect(sent.at(-1)).toEqual({ type: 'layout', layout: { ...EMPTY_LAYOUT, hidden: ['Name', 'Fax'] } });
    // the filter survives the re-render and the button now shows the fields again
    expect((document.getElementById('columnsFilter') as HTMLInputElement).value).toBe('a');
    expect(document.getElementById('toggleAll')?.textContent).toBe('Show all');
    input.value = 'zzz';
    input.dispatchEvent(new Event('input'));
    expect((document.querySelector('#columnsPanel .no-match') as HTMLElement).hidden).toBe(false);
  });
});
