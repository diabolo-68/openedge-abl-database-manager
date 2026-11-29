// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';
import type { FromSql, SqlConnectionState } from '../../src/sql/messages';
import type { SqlColumn, SqlRowsResult } from '../../src/sql/sqlEngine';
import { resultToCsv, resultToJson, resultToTsv, resultToXlsx } from '../../src/sql/sqlExport';
import { SqlHistory } from '../../src/sql/sqlHistory';
import { planSqlExplorer, sqlTarget } from '../../src/sql/sqlTarget';
import { MemoryStore } from '../../src/state/stores';
import { SqlResultsView, compareValues, shortStatement } from '../../webview/sqlResultsView';

const columns: SqlColumn[] = [
  { name: 'CustNum', label: 'CustNum', type: 'integer', numeric: true, precision: 10, scale: 0 },
  { name: 'Name', label: 'Name', type: 'varchar', numeric: false, precision: 60, scale: 0 },
  { name: 'Balance', label: 'Balance', type: 'numeric', numeric: true, precision: 17, scale: 2 },
];
const rows = [
  [3000, 'Lift Tours', '903.64'],
  [3005, 'Urpon, "Frisbee"', null],
  [3010, 'Hoops', '1199.95'],
];

describe('SQL result export', () => {
  it('writes CSV, TSV and JSON', () => {
    expect(resultToCsv(columns, rows)).toBe('CustNum,Name,Balance\r\n3000,Lift Tours,903.64\r\n3005,"Urpon, ""Frisbee""",\r\n3010,Hoops,1199.95\r\n');
    expect(resultToTsv(columns, [[1, 'a\tb\nc', null]])).toBe('CustNum\tName\tBalance\n1\ta b c\t');
    expect(JSON.parse(resultToJson(columns, rows))).toEqual([
      { CustNum: 3000, Name: 'Lift Tours', Balance: 903.64 },
      { CustNum: 3005, Name: 'Urpon, "Frisbee"', Balance: null },
      { CustNum: 3010, Name: 'Hoops', Balance: 1199.95 },
    ]);
    // a decimal that a JavaScript number cannot hold exactly stays text
    expect(JSON.parse(resultToJson(columns, [[1, 'x', '12345678901234567.89']]))[0].Balance).toBe('12345678901234567.89');
  });

  it('writes an XLSX workbook', () => {
    const x = resultToXlsx('s2k', columns, rows);
    expect(x.subarray(0, 2).toString()).toBe('PK');
    expect(x.includes(Buffer.from('<v>903.64</v>'))).toBe(true);
  });
});

describe('SQL history', () => {
  const entry = (sql: string, db = 's2k') => ({ sql, project: 'p', sessionId: 's1', db, time: '2026-11-29T10:00:00Z', durationMs: 5, rows: 1, ok: true });

  it('keeps the newest first, without repeating a statement, bounded', async () => {
    const h = new SqlHistory(new MemoryStore(), () => 3);
    for (const q of ['a', 'b', 'c', 'a', 'd']) await h.add(entry(q));
    expect(h.entries().map((e) => e.sql)).toEqual(['d', 'a', 'c']);
    await h.add(entry('a', 'other'));
    expect(h.entries().map((e) => `${e.sql}@${e.db}`)).toEqual(['a@other', 'd@s2k', 'a@s2k']);
    await h.remove(1);
    expect(h.entries()).toHaveLength(2);
    await h.clear();
    expect(h.entries()).toEqual([]);
  });

  it('remembers the last value of each parameter', async () => {
    const h = new SqlHistory(new MemoryStore());
    await h.setParameterValue('Country', 'USA');
    expect(h.parameterValue('country')).toBe('USA');
    expect(h.parameterValue('other')).toBeUndefined();
  });
});

describe('SQL Explorer (sqlexp)', () => {
  const target = sqlTarget('s2k', '-db /db/s2k -H dbhost -S 5000');
  it('starts sqlexp -char of the runtime on the SQL broker, without the password', () => {
    expect(planSqlExplorer({ platform: 'win32', dlc: 'C:\\Progress\\OpenEdge', target, user: 'bob' })).toEqual({
      executable: 'C:\\Progress\\OpenEdge\\bin\\sqlexp.bat',
      args: ['-char', '-db', 's2k', '-H', 'dbhost', '-S', '5000', '-user', 'bob'],
    });
    expect(planSqlExplorer({ platform: 'linux', dlc: '/usr/dlc/', target, user: 'bob' })).toEqual({
      executable: '/usr/bin/env',
      args: ['TERM=xterm', '/usr/dlc/bin/sqlexp', '-char', '-db', 's2k', '-H', 'dbhost', '-S', '5000', '-user', 'bob'],
    });
  });
});

describe('SQL results webview', () => {
  let sent: FromSql[];
  let view: SqlResultsView;
  const conn: SqlConnectionState = { db: 's2k', user: 'bob', url: 'jdbc:datadirect:openedge://localhost:5000;databaseName=s2k', readOnly: false, autoCommit: true, inTransaction: false };
  const result = (over: Partial<SqlRowsResult> = {}): SqlRowsResult => ({ kind: 'rows', columns, rows: rows.map((r) => [...r]), more: false, warnings: [], autoCommit: true, durationMs: 12, ...over });
  beforeEach(() => {
    sent = [];
    document.body.innerHTML = '<div id="app" data-view="sql"></div>';
    view = new SqlResultsView(document.getElementById('app')!, { postMessage: (m) => sent.push(m) });
    view.receive({ type: 'init', title: 's2k — e2e' });
  });
  const cells = () => [...document.querySelectorAll('table.sql-grid tbody tr')].map((tr) => [...tr.querySelectorAll('td')].map((td) => td.textContent));

  it('shows the rows of a SELECT in its own tab, NULL as ?', () => {
    view.receive({ type: 'batch', batch: 1, count: 1, connection: conn });
    expect(document.querySelector('.status')!.textContent).toBe('running 1 of 1…');
    expect((document.getElementById('cancel') as HTMLButtonElement).hidden).toBe(false);
    view.receive({ type: 'outcome', batch: 1, outcome: { index: 0, statement: 'SELECT * FROM PUB."Customer"', result: result() } });
    view.receive({ type: 'done', batch: 1, cancelled: false });
    expect([...document.querySelectorAll('.tabs button')].map((b) => b.textContent)).toEqual(['1 · 3 rows', 'Messages']);
    expect(cells()).toEqual([
      ['1', '3000', 'Lift Tours', '903.64'],
      ['2', '3005', 'Urpon, "Frisbee"', '?'],
      ['3', '3010', 'Hoops', '1199.95'],
    ]);
    expect(document.querySelector('td.null')!.textContent).toBe('?');
    expect(document.querySelector('.status')!.textContent).toBe('1 statement run · 12 ms');
    expect((document.getElementById('cancel') as HTMLButtonElement).hidden).toBe(true);
  });

  it('sorts by a column (numbers as numbers, unknown last), then descending, then back', () => {
    view.receive({ type: 'batch', batch: 1, count: 1, connection: conn });
    view.receive({ type: 'outcome', batch: 1, outcome: { index: 0, statement: 'select', result: result() } });
    const th = () => document.querySelector<HTMLElement>('th[data-col="2"]')!;
    th().click();
    expect(cells().map((r) => r[3])).toEqual(['903.64', '1199.95', '?']);
    th().click();
    expect(cells().map((r) => r[3])).toEqual(['1199.95', '903.64', '?']);
    expect(th().textContent).toBe('Balance ▼');
    th().click();
    expect(cells().map((r) => r[1])).toEqual(['3000', '3005', '3010']);
    expect(compareValues('10', '9', true)).toBeGreaterThan(0);
    expect(compareValues('10', '9', false)).toBeLessThan(0);
  });

  it('fetches more rows, copies and exports', () => {
    view.receive({ type: 'batch', batch: 1, count: 1, connection: conn });
    view.receive({ type: 'outcome', batch: 1, outcome: { index: 0, statement: 'select', result: result({ more: true, cursor: 1 }) } });
    view.receive({ type: 'done', batch: 1, cancelled: false });
    expect(document.querySelector('.result-actions .count')!.textContent).toBe('3 rows read, more available · 12 ms');
    document.getElementById('more')!.click();
    expect(sent.pop()).toEqual({ type: 'fetchMore', index: 0 });
    view.receive({ type: 'rows', batch: 1, index: 0, rows: [[3015, 'More', '1.00']], more: false });
    expect(cells()).toHaveLength(4);
    expect(document.getElementById('more')).toBeNull();
    document.getElementById('copy')!.click();
    expect(sent.pop()).toEqual({ type: 'copy', index: 0 });
    document.querySelector<HTMLElement>('[data-export="xlsx"]')!.click();
    expect(sent.pop()).toEqual({ type: 'export', index: 0, format: 'xlsx' });
  });

  it('lists every statement in Messages, with errors and their hints', () => {
    view.receive({ type: 'batch', batch: 2, count: 3, connection: conn });
    view.receive({ type: 'outcome', batch: 2, outcome: { index: 0, statement: 'UPDATE PUB."Item" SET x = 1', result: { kind: 'count', count: 4, warnings: [], autoCommit: true, durationMs: 3 } } });
    view.receive({ type: 'outcome', batch: 2, outcome: { index: 1, statement: '-- c\nSELECT nope', error: { message: 'Column not found', sqlState: '42S22', hint: 'Check it' } } });
    view.receive({ type: 'done', batch: 2, cancelled: false });
    expect(view.tab).toBe('messages');
    expect([...document.querySelectorAll('.tabs button')].map((b) => b.textContent)).toEqual(['2 · error', 'Messages']);
    expect([...document.querySelectorAll('.message .what')].map((e) => e.textContent)).toEqual(['✔ 4 rows affected · 3 ms', '✖ Column not found · SQLSTATE 42S22']);
    expect(document.querySelector('.message.error .hint')!.textContent).toBe('Check it');
    expect(document.querySelector('.messages > .note')!.textContent).toBe('1 statement(s) not run after the error.');
    // an old batch is ignored
    view.receive({ type: 'outcome', batch: 1, outcome: { index: 0, statement: 'x', result: result() } });
    expect(view.outcomes).toHaveLength(2);
  });

  it('commits, rolls back, toggles auto-commit and cancels', () => {
    view.receive({ type: 'batch', batch: 1, count: 1, connection: conn });
    document.getElementById('cancel')!.click();
    expect(sent.pop()).toEqual({ type: 'cancel' });
    view.receive({ type: 'done', batch: 1, cancelled: true });
    expect(document.querySelector('.status')!.textContent).toBe('cancelled');
    expect((document.getElementById('commit') as HTMLButtonElement).disabled).toBe(true);
    view.receive({ type: 'connection', connection: { ...conn, autoCommit: false, inTransaction: true } });
    expect(document.querySelector('.badge.warn')!.textContent).toBe('● transaction open');
    document.getElementById('commit')!.click();
    expect(sent.pop()).toEqual({ type: 'commit' });
    document.getElementById('rollback')!.click();
    expect(sent.pop()).toEqual({ type: 'rollback' });
    const auto = document.getElementById('autocommit') as HTMLInputElement;
    expect(auto.checked).toBe(false);
    auto.checked = true;
    auto.dispatchEvent(new Event('change'));
    expect(sent.pop()).toEqual({ type: 'autoCommit', value: true });
  });

  it('labels a query plan tab', () => {
    view.receive({ type: 'batch', batch: 1, count: 2, connection: conn });
    view.receive({ type: 'outcome', batch: 1, outcome: { index: 0, statement: 'SELECT 1', result: result() } });
    view.receive({ type: 'outcome', batch: 1, outcome: { index: 1, statement: '-- plan of: SELECT 1', result: result() } });
    expect([...document.querySelectorAll('.tabs button')].map((b) => b.textContent)).toEqual(['1 · 3 rows', '2 · plan', 'Messages']);
  });

  it('shortens statements for the tabs and messages', () => {
    expect(shortStatement('-- note\nSELECT *\n  FROM /* x */ PUB."Customer"')).toBe('SELECT * FROM PUB."Customer"');
    expect(shortStatement('x'.repeat(100), 10)).toBe('xxxxxxxxx…');
  });
});
