// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';
import type { FromMonitor } from '../../src/monitor/messages';
import { DEFAULT_THRESHOLDS, toPoint } from '../../src/monitor/metrics';
import { parseTopTables, rangeAdvice, rankTables, tablesToCsv } from '../../src/monitor/tableActivity';
import type { MonitorSample, TableActivity, TableRange } from '../../src/monitor/types';
import { barWidth, renderBarChart } from '../../webview/barChart';
import { MonitorView } from '../../webview/monitorView';
import { DEFAULT_USER_OPTIONS } from '../../src/monitor/userActivity';

const tables: TableActivity[] = [
  { num: 2, name: 'Customer', reads: 5000, creates: 10, updates: 3, deletes: 0 },
  { num: 4, name: 'Order', reads: 12000, creates: 0, updates: 3, deletes: 1 },
  { num: 5, name: 'Item', reads: 5000, creates: 0, updates: 0, deletes: null },
  { num: 6, name: 'Benefits', reads: 0, creates: 0, updates: 0, deletes: 0 },
];
const allTracked: TableRange = { base: 1, size: 50, userTables: 4, highest: 6, untrackedCount: 0, untracked: [] };

function sample(range: TableRange = allTracked): MonitorSample {
  return {
    time: '2026-11-28T10:00:00.000Z',
    db: 's2k',
    counters: { commits: 1, recReads: 22000, upTime: 7200 },
    status: { startTime: '2026-11-28T08:00:00' },
    tables,
    tableRange: range,
  };
}

describe('table activity', () => {
  it('ranks the tables per counter, highest first, ties by name, without zero or unknown values', () => {
    expect(rankTables(tables, 'reads', 15).map((t) => `${t.name}=${t.value}`)).toEqual(['Order=12000', 'Customer=5000', 'Item=5000']);
    expect(rankTables(tables, 'reads', 2).map((t) => t.name)).toEqual(['Order', 'Customer']);
    expect(rankTables(tables, 'updates', 15).map((t) => t.name)).toEqual(['Customer', 'Order']);
    expect(rankTables(tables, 'deletes', 15).map((t) => t.name)).toEqual(['Order']);
    expect(rankTables(undefined, 'reads', 15)).toEqual([]);
  });

  it('accepts a top N of 1 to 100 only', () => {
    expect(parseTopTables(1)).toBe(1);
    expect(parseTopTables(100)).toBe(100);
    for (const bad of [0, 101, 2.5, '15', null, Number.NaN]) expect(parseTopTables(bad)).toBeUndefined();
  });

  it('explains which tables _TableStat does not track and how to fix it', () => {
    expect(rangeAdvice(allTracked)).toBeUndefined();
    expect(rangeAdvice(undefined)).toBeUndefined();
    expect(rangeAdvice({ base: 1, size: 50, userTables: 57, highest: 57, untrackedCount: 7, untracked: ['T51', 'T52', 'T53', 'T54', 'T55', 'T56', 'T57'] })).toBe(
      '7 of 57 tables are not tracked (T51, T52, T53, T54, T55, …): _TableStat covers tables 1 to 50. Start the database with -tablerangesize 57.',
    );
    expect(rangeAdvice({ base: 10, size: 50, userTables: 20, highest: 20, untrackedCount: 9, untracked: ['A'] })).toMatch(/-basetable 1 -tablerangesize 20\.$/);
  });

  it('exports the table activity as CSV', () => {
    const csv = tablesToCsv([...tables, { num: 9, name: 'a,b', reads: 1, creates: 0, updates: 0, deletes: 0 }]);
    expect(csv.split('\r\n')).toEqual([
      'table,number,reads,creates,updates,deletes',
      '"a,b",9,1,0,0,0',
      'Benefits,6,0,0,0,0',
      'Customer,2,5000,10,3,0',
      'Item,5,5000,0,0,',
      'Order,4,12000,0,3,1',
      '',
    ]);
  });
});

describe('bar chart', () => {
  it('draws bars relative to the largest one, a small bar for any value above 0', () => {
    expect(barWidth(50, 200)).toBe(25);
    expect(barWidth(200, 200)).toBe(100);
    expect(barWidth(1, 1e6)).toBe(0.5);
    expect(barWidth(0, 10)).toBe(0);
    expect(barWidth(5, 0)).toBe(0);
  });

  it('can be clicked and used with the keyboard', () => {
    const picked: string[] = [];
    const chart = renderBarChart(
      [
        { label: 'Order', value: 12000 },
        { label: 'Customer', value: 3000 },
      ],
      { color: 'red', label: 'Record reads', onSelect: (t) => picked.push(t) },
    );
    document.body.replaceChildren(chart);
    const rows = [...chart.querySelectorAll<HTMLElement>('.bar-row')];
    expect(rows.map((r) => [r.querySelector('.bar-label')!.textContent, r.querySelector('.bar-value')!.textContent, r.querySelector<HTMLElement>('.bar-fill')!.style.width])).toEqual([
      ['Order', '12k', '100%'],
      ['Customer', '3000', '25%'],
    ]);
    expect(rows[0].title).toBe('Order: 12,000 — click to open the table');
    expect(rows[0].tabIndex).toBe(0);
    expect(chart.getAttribute('aria-label')).toBe('Record reads');
    rows[1].click();
    rows[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    expect(picked).toEqual(['Customer', 'Order']);
  });

  it('says when there is no bar', () => {
    expect(renderBarChart([], { color: 'red', label: 'x', empty: 'Nothing' }).textContent).toBe('Nothing');
  });
});

describe('Tables page of the monitor', () => {
  let sent: FromMonitor[];
  let view: MonitorView;
  beforeEach(() => {
    sent = [];
    document.body.innerHTML = '<div id="app" data-view="monitor"></div>';
    view = new MonitorView(document.getElementById('app')!, { postMessage: (m) => sent.push(m) });
    view.receive({ type: 'init', title: 's2k', db: 's2k', intervalSeconds: 5, historyMinutes: 60, thresholds: DEFAULT_THRESHOLDS, points: [], paused: false, topTables: 2, userOptions: DEFAULT_USER_OPTIONS });
  });
  const feed = (range?: TableRange) => {
    const s = sample(range);
    view.receive({ type: 'sample', point: toPoint(undefined, s), sample: s, warnings: [] });
  };
  const bars = (c: string) => [...document.querySelectorAll(`.card[data-chart="tables-${c}"] .bar-label`)].map((e) => e.textContent);

  it('shows one chart per counter with the top N tables since the database started', () => {
    document.querySelector<HTMLButtonElement>('.tabs button[data-tab="tables"]')!.click();
    expect(sent.pop()).toEqual({ type: 'tab', tab: 'tables' });
    expect(document.querySelector('#content .note')!.textContent).toBe('Waiting for the first sample…');
    feed();
    expect([...document.querySelectorAll('.table-activity .card h3')].map((e) => e.textContent)).toEqual(['Record reads', 'Records created', 'Records updated', 'Records deleted']);
    expect(bars('reads')).toEqual(['Order', 'Customer']);
    expect(bars('creates')).toEqual(['Customer']);
    expect(bars('deletes')).toEqual(['Order']);
    expect(document.querySelector('.card[data-chart="tables-reads"] .legend b')!.textContent).toBe('22k');
    expect(document.querySelector('.activity-info')!.textContent).toMatch(/^Totals since the database started \(2026-11-28T08:00:00\) · top 2 tables/);
    expect(document.querySelector('.range-warning')).toBeNull();
  });

  it('hides the time window and shows the top N list on the Tables page only', () => {
    const top = document.getElementById('top') as HTMLSelectElement;
    const win = document.getElementById('window') as HTMLSelectElement;
    expect([top.hidden, win.hidden]).toEqual([true, false]);
    view.setTab('tables');
    expect([top.hidden, win.hidden]).toEqual([false, true]);
  });

  it('changes the top N from the toolbar', () => {
    view.setTab('tables');
    feed();
    const top = document.getElementById('top') as HTMLSelectElement;
    // the value of the settings (2) is offered next to the usual choices
    expect([...top.options].map((o) => o.value)).toEqual(['2', '5', '10', '15', '20', '30', '50']);
    top.value = '5';
    top.dispatchEvent(new Event('change'));
    expect(sent.pop()).toEqual({ type: 'topTables', count: 5 });
    view.receive({ type: 'topTables', count: 5 });
    expect(document.getElementById('top')).toBe(top); // not rebuilt: the keyboard focus stays on the list
    expect(bars('reads')).toEqual(['Order', 'Customer', 'Item']);
  });

  it('opens a table from its bar', () => {
    view.setTab('tables');
    feed();
    document.querySelector<HTMLElement>('.card[data-chart="tables-reads"] .bar-row[data-label="Customer"]')!.click();
    expect(sent.pop()).toEqual({ type: 'openTable', table: 'Customer' });
  });

  it('warns about the tables outside the statistics range', () => {
    view.setTab('tables');
    feed({ base: 1, size: 3, userTables: 4, highest: 6, untrackedCount: 2, untracked: ['Item', 'Benefits'] });
    expect(document.querySelector('.range-warning')!.textContent).toMatch(/^⚠ 2 of 4 tables are not tracked \(Item, Benefits\).*-tablerangesize 6\.$/);
  });
});
