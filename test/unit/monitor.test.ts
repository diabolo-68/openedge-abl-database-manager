// @vitest-environment jsdom
import * as os from 'node:os';
import { beforeEach, describe, expect, it } from 'vitest';
import { refreshLabel, refreshSeconds, type FromMonitor } from '../../src/monitor/messages';
import { CHARTS, DEFAULT_THRESHOLDS, MetricHistory, formatDuration, pointsToCsv, toPoint, warnings } from '../../src/monitor/metrics';
import { planPromon } from '../../src/monitor/promon';
import type { MonitorSample } from '../../src/monitor/types';
import { formatValue, niceMax, renderChart, seriesPath } from '../../webview/chart';
import { MonitorView } from '../../webview/monitorView';
import { DEFAULT_USER_OPTIONS } from '../../src/monitor/userActivity';

const T0 = Date.parse('2026-11-28T10:00:00.000Z');

function sample(sec: number, c: Partial<Record<string, number>> = {}, extra: Partial<MonitorSample> = {}): MonitorSample {
  return {
    time: new Date(T0 + sec * 1000).toISOString(),
    db: 's2k',
    counters: {
      commits: 100, undos: 2, recReads: 1000, recUpdates: 50, recCreates: 10, recDeletes: 1, dbReads: 300, dbWrites: 40,
      biWrites: 20, aiWrites: 0, logicalReads: 10000, osReads: 500, lockShareWaits: 0, lockExclWaits: 0, lockUpgWaits: 0, lockRecGetWaits: 0, upTime: 3600 + sec,
      ...c,
    } as Record<string, number>,
    status: { totalBuffers: 1000, usedBuffers: 250, users: 3, openTransactions: 1, numLocks: 20, lockTableSize: 100 },
    transactions: [{ id: 1, usr: 5, state: 'ACTIVE', startTime: '', duration: 42 }],
    areas: [{ num: 6, name: 'Schema Area', totalBlocks: 1000, hiWater: 950, extents: 1, freeBlocks: 50, type: 'Data' }],
    ...extra,
  };
}

describe('monitor refresh interval', () => {
  it('accepts whole seconds from 1 s to 1 hour only', () => {
    expect(refreshSeconds(1)).toBe(1);
    expect(refreshSeconds(3600)).toBe(3600);
    for (const bad of [0, -5, 2.5, 3601, Number.NaN, '5', null, undefined]) expect(refreshSeconds(bad)).toBeUndefined();
  });

  it('labels the intervals', () => {
    expect(refreshLabel(5)).toBe('5 s');
    expect(refreshLabel(60)).toBe('1 min');
    expect(refreshLabel(90)).toBe('90 s');
    expect(refreshLabel(300)).toBe('5 min');
  });
});

describe('monitor metrics', () => {
  it('has no rates for the first sample, but gauges', () => {
    const p = toPoint(undefined, sample(0));
    expect(p.t).toBe(T0);
    expect(p.values.commits).toBeNull();
    expect(p.values.bufferHit).toBeNull();
    expect(p.values).toMatchObject({ bufferUse: 25, users: 3, openTransactions: 1, oldestTransaction: 42, lockTableUse: 20 });
    expect(p.areas).toEqual({ 'Schema Area': 95 });
  });

  it('computes rates per second and the buffer hit ratio between two samples', () => {
    const p = toPoint(sample(0), sample(10, { commits: 150, recReads: 6000, logicalReads: 20000, osReads: 1500, lockExclWaits: 30 }));
    expect(p.values.commits).toBe(5);
    expect(p.values.recReads).toBe(500);
    expect(p.values.bufferHit).toBe(90); // 10000 logical reads, 1000 from disk
    expect(p.values.lockWaits).toBe(3);
  });

  it('treats a counter reset (database restart) as unknown', () => {
    expect(toPoint(sample(0, { commits: 500 }), sample(5, { commits: 3 })).values.commits).toBeNull();
  });

  it('reports 100 % buffer hits when nothing was read', () => {
    expect(toPoint(sample(0), sample(5)).values.bufferHit).toBe(100);
  });

  it('keeps a history bounded by age and returns time windows', () => {
    const h = new MetricHistory(1);
    for (let i = 0; i <= 120; i += 10) h.add(toPoint(undefined, sample(i)));
    expect(h.points[0].t).toBe(T0 + 60_000);
    expect(h.window(30_000).map((p) => (p.t - T0) / 1000)).toEqual([90, 100, 110, 120]);
    expect(h.window(0)).toHaveLength(7);
    expect(h.last?.t).toBe(T0 + 120_000);
  });

  it('exports CSV with one column per metric and storage area', () => {
    const csv = pointsToCsv([toPoint(undefined, sample(0)), toPoint(sample(0), sample(10, { commits: 120 }))]);
    const lines = csv.trim().split('\r\n');
    expect(lines).toHaveLength(3);
    expect(lines[0]).toMatch(/^time,Commits \(\/s\),/);
    expect(lines[0]).toContain('Area Schema Area (%)');
    expect(lines[2]).toMatch(/^2026-11-28T10:00:10\.000Z,2,/);
    expect(csv).toMatchSnapshot();
  });

  it('ignores areas with a variable extent (they grow, they are never full)', () => {
    const p = toPoint(undefined, sample(0, {}, { areas: [{ num: 6, name: 'Data', totalBlocks: 100, hiWater: 99, extents: 2, freeBlocks: 1, type: 'Data', variable: true }] }));
    expect(p.areas).toEqual({});
    expect(warnings(p, DEFAULT_THRESHOLDS)).toEqual([]);
  });

  it('checks the thresholds', () => {
    const p = toPoint(sample(0), sample(10, { logicalReads: 11000, osReads: 700 }), );
    expect(warnings(p, DEFAULT_THRESHOLDS)).toEqual(['buffer hits 80% < 90%', 'area "Schema Area" 95% full']);
    expect(warnings(p, {})).toEqual([]);
    expect(warnings(toPoint(undefined, sample(0, {}, { transactions: [{ id: 1, usr: 1, state: 'ACTIVE', startTime: '', duration: 900 }] })), DEFAULT_THRESHOLDS)).toContain(
      'transaction open for 900s',
    );
    expect(warnings(undefined, DEFAULT_THRESHOLDS)).toEqual([]);
  });

  it('formats durations', () => {
    expect(formatDuration(65)).toBe('1m 05s');
    expect(formatDuration(3 * 3600 + 120)).toBe('3h 02m');
    expect(formatDuration(3 * 86400 + 4 * 3600)).toBe('3d 4h');
  });
});

describe('SVG chart', () => {
  it('picks nice scales and formats values', () => {
    expect([0, 0.3, 7, 12, 99, 101, 2600].map(niceMax)).toEqual([1, 0.5, 10, 20, 100, 200, 5000]);
    expect([3, 2.5, 12.34, 15000, 2500000].map(formatValue)).toEqual(['3', '2.50', '12.3', '15k', '2.5M']);
  });

  it('breaks lines where values are unknown', () => {
    const d = seriesPath(
      [
        { t: 0, v: 1 },
        { t: 1, v: 2 },
        { t: 2, v: null },
        { t: 3, v: 3 },
      ],
      (t) => t * 10,
      (v) => v,
    );
    expect(d).toBe('M0.0,1.0L10.0,2.0M30.0,3.0');
  });

  it('draws one path per series, a threshold line, axes and a hover readout', () => {
    const svg = renderChart(
      [
        { label: 'A', color: 'red', points: [{ t: 0, v: 50 }, { t: 1000, v: 80 }] },
        { label: 'B', color: 'blue', points: [{ t: 0, v: 10 }, { t: 1000, v: null }] },
        { label: 'C', color: 'green', points: [] },
      ],
      { from: 0, to: 1000, percent: true, unit: '%', threshold: { value: 90, label: 'min 90%' } },
    );
    expect(svg.querySelectorAll('path.series')).toHaveLength(2);
    expect(svg.querySelector('line.threshold')).not.toBeNull();
    expect([...svg.querySelectorAll('text.axis')].map((t) => t.textContent)).toContain('100%');
    (svg as unknown as { showHover: (t: number) => void }).showHover(900);
    expect(svg.querySelector('text.hover-text')!.textContent).toMatch(/A 80%  B –  C –$/);
    expect(svg.querySelector('g.hover')!.getAttribute('visibility')).toBe('visible');
  });
});

describe('monitor webview', () => {
  let sent: FromMonitor[];
  let view: MonitorView;
  beforeEach(() => {
    sent = [];
    document.body.innerHTML = '<div id="app" data-view="monitor"></div>';
    view = new MonitorView(document.getElementById('app')!, { postMessage: (m) => sent.push(m) });
    view.receive({ type: 'init', title: 's2k — e2e', db: 's2k', intervalSeconds: 5, historyMinutes: 60, thresholds: DEFAULT_THRESHOLDS, points: [], paused: false, topTables: 15, userOptions: DEFAULT_USER_OPTIONS });
  });
  const feed = () => {
    const a = sample(0);
    const b = sample(5, { commits: 110, logicalReads: 10100, osReads: 520 });
    view.receive({ type: 'sample', point: toPoint(undefined, a), sample: a, warnings: [] });
    view.receive({ type: 'sample', point: toPoint(a, b), sample: b, warnings: ['buffer hits 80% < 90%'] });
  };

  it('shows KPI tiles and one chart card per chart plus the storage areas', () => {
    feed();
    expect(document.querySelectorAll('.card')).toHaveLength(CHARTS.length + 1);
    const tiles = [...document.querySelectorAll('.tile')].map((t) => `${t.querySelector('.label')!.textContent}=${t.querySelector('.value')!.textContent}`);
    expect(tiles).toContain('commits / s=2');
    expect(tiles).toContain('buffer hits=80%');
    expect(document.querySelector('.tile.warn .label')!.textContent).toBe('buffer hits');
    expect(document.querySelector('.status')!.textContent).toMatch(/every 5 s · up 1h 00m · 2 samples · ⚠ buffer hits 80% < 90%/);
    expect(document.querySelectorAll('.card[data-chart="transactions"] path.series').length).toBeGreaterThan(0);
  });

  it('shows the PROMON-like tables on the other tabs', () => {
    feed();
    (document.querySelector('.tabs button[data-tab="areas"]') as HTMLButtonElement).click();
    expect(sent.pop()).toEqual({ type: 'tab', tab: 'areas' });
    expect([...document.querySelectorAll('table.vst tbody td')].map((td) => td.textContent)).toEqual(['6', 'Schema Area', 'Data', '1', '1000', '950', '95', 'fixed']);
    (document.querySelector('.tabs button[data-tab="locks"]') as HTMLButtonElement).click();
    expect(document.querySelector('table.vst td.empty')!.textContent).toBe('None');
  });

  it('pauses, resumes and exports', () => {
    (document.getElementById('pause') as HTMLButtonElement).click();
    expect(sent.pop()).toEqual({ type: 'pause', paused: true });
    view.receive({ type: 'paused', paused: true });
    expect(document.getElementById('pause')!.textContent).toBe('▶ Resume');
    expect(document.getElementById('app')!.classList.contains('paused')).toBe(true);
    (document.getElementById('export') as HTMLButtonElement).click();
    expect(sent.pop()).toEqual({ type: 'export' });
  });

  it('starts the chart window at the first sample while the history is shorter', () => {
    feed();
    const labels = [...document.querySelectorAll('.card[data-chart="transactions"] text.axis')].map((t) => t.textContent);
    expect(labels).toContain(new Date(T0).toTimeString().slice(0, 8));
  });

  it('explains an empty storage area chart', () => {
    const a = sample(0, {}, { areas: [{ num: 6, name: 'Data', totalBlocks: 100, hiWater: 50, extents: 1, freeBlocks: 1, type: 'Data', variable: true }] });
    view.receive({ type: 'sample', point: toPoint(undefined, a), sample: a, warnings: [] });
    expect(document.querySelector('.card[data-chart="areas"] .note')!.textContent).toMatch(/variable extent/);
  });

  it('changes the refresh interval from the toolbar', () => {
    const select = document.getElementById('refresh') as HTMLSelectElement;
    expect([...select.options].map((o) => o.text)).toEqual(['every 1 s', 'every 2 s', 'every 5 s', 'every 10 s', 'every 15 s', 'every 30 s', 'every 1 min']);
    expect(select.value).toBe('5');
    select.value = '30';
    select.dispatchEvent(new Event('change'));
    expect(sent.pop()).toEqual({ type: 'interval', seconds: 30 });
    // the extension confirms: the status shows it, the list keeps it selected
    view.receive({ type: 'interval', seconds: 30 });
    expect(document.querySelector('.status')!.textContent).toMatch(/^every 30 s/);
    expect(document.getElementById('refresh')).toBe(select); // not rebuilt: the keyboard focus stays on the list
    expect(select.value).toBe('30');
  });

  it('offers the interval of the settings when it is not one of the choices', () => {
    view.receive({ type: 'init', title: 's2k', db: 's2k', intervalSeconds: 7, historyMinutes: 60, thresholds: DEFAULT_THRESHOLDS, points: [], paused: false, topTables: 15, userOptions: DEFAULT_USER_OPTIONS });
    const select = document.getElementById('refresh') as HTMLSelectElement;
    expect(select.value).toBe('7');
    expect([...select.options].map((o) => o.value)).toEqual(['1', '2', '5', '7', '10', '15', '30', '60']);
  });

  it('changes the time window', () => {
    feed();
    const select = document.getElementById('window') as HTMLSelectElement;
    select.value = '0';
    select.dispatchEvent(new Event('change'));
    expect(view.windowMs).toBe(0);
  });
});

describe('PROMON', () => {
  it('runs promon on the local database path', () => {
    expect(planPromon({ platform: 'linux', dlc: '/usr/dlc', connect: '-db db/s2k -1', rootDir: '/work/p' })).toEqual({
      executable: '/usr/bin/env',
      args: ['TERM=xterm', '/usr/dlc/bin/promon', '/work/p/db/s2k'],
      cwd: '/work/p/db',
      dbPath: '/work/p/db/s2k',
    });
    const win = planPromon({ platform: 'win32', dlc: 'C:\\dlc', connect: '-db s2k -H localhost -S 5000', rootDir: 'C:\\p', physicalName: 'D:\\dbs\\s2k.db' });
    expect(win).toEqual({ executable: 'cmd.exe', args: ['/d', '/c', 'C:\\dlc\\bin\\promon.bat', 'D:\\dbs\\s2k'], cwd: 'D:\\dbs', dbPath: 'D:\\dbs\\s2k' });
  });

  it('refuses databases on another machine', () => {
    expect(() => planPromon({ platform: 'linux', dlc: '/usr/dlc', connect: '-db s2k -H dbserver -S 5000', rootDir: '/p' })).toThrow(/PROMON: dbserver is another machine/);
    expect(() => planPromon({ platform: 'linux', dlc: '/usr/dlc', connect: `-db s2k -H ${os.hostname()} -S 5000`, rootDir: '/p', physicalName: '/db/s2k' })).not.toThrow();
    expect(() => planPromon({ platform: 'linux', dlc: '/usr/dlc', connect: '-pf x.pf', rootDir: '/p' })).toThrow(/No database path/);
  });
});
