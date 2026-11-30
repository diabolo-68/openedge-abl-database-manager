import { CHARTS, DEFAULT_THRESHOLDS, METRICS, MetricHistory, MetricId, Thresholds, formatDuration } from '../src/monitor/metrics';
import { REFRESH_CHOICES, refreshLabel, type FromMonitor, type MonitorTab, type ToMonitor } from '../src/monitor/messages';
import { TABLE_COUNTERS, TABLE_COUNTER_LABELS, TOP_TABLES_CHOICES, DEFAULT_TOP_TABLES, rangeAdvice, rankTables } from '../src/monitor/tableActivity';
import type { MonitorSample } from '../src/monitor/types';
import {
  DEFAULT_USER_OPTIONS,
  GROUP_BY,
  GROUP_BY_LABELS,
  SNAPSHOT_COUNTERS,
  USER_COUNTERS,
  USER_COUNTER_LABELS,
  drillKey,
  groupUsers,
  hitRate,
  rankBy,
  tablesOfUsers,
  userRates,
  usersOfTable,
  type Drill,
  type GroupBy,
  type UserGroup,
  type UserOptions,
} from '../src/monitor/userActivity';
import { renderBarChart } from './barChart';
import { SERIES_COLORS, formatValue, renderChart } from './chart';
import { h } from './tableView';

export interface MonitorHost {
  postMessage(msg: FromMonitor): void;
}

const WINDOWS: [string, number][] = [
  ['5 min', 5 * 60_000],
  ['15 min', 15 * 60_000],
  ['1 hour', 60 * 60_000],
  ['All', 0],
];

const TABS: [MonitorTab, string][] = [
  ['charts', 'Charts'],
  ['tables', 'Tables'],
  ['userActivity', 'User activity'],
  ['users', 'Users'],
  ['locks', 'Locks'],
  ['transactions', 'Transactions'],
  ['areas', 'Storage areas'],
  ['params', 'Parameters'],
];

/** Database monitor: KPI tiles, charts of the sampled values, PROMON-like tables. */
export class MonitorView {
  history = new MetricHistory(60);
  windowMs = 5 * 60_000;
  tab: MonitorTab = 'charts';
  paused = false;
  thresholds: Thresholds = DEFAULT_THRESHOLDS;
  last?: MonitorSample;
  warnings: string[] = [];
  topTables = DEFAULT_TOP_TABLES;
  userOptions: UserOptions = DEFAULT_USER_OPTIONS;
  /** drill-down of the User activity page */
  drill?: Drill;
  /** the last two samples with user activity (per-second rates) */
  usersLast?: MonitorSample;
  usersPrev?: MonitorSample;
  /** a mouse button is down on the page; deferred: a redraw waits for its release */
  private pressed = false;
  private deferred = false;
  private title = '';
  private interval = 5;
  private content!: HTMLElement;
  private header!: HTMLElement;

  constructor(
    private readonly root: HTMLElement,
    private readonly host: MonitorHost,
  ) {}

  receive(msg: ToMonitor): void {
    switch (msg.type) {
      case 'init':
        this.title = msg.title;
        this.interval = msg.intervalSeconds;
        this.history = new MetricHistory(msg.historyMinutes);
        for (const p of msg.points) this.history.add(p);
        this.thresholds = msg.thresholds;
        this.paused = msg.paused;
        this.topTables = msg.topTables;
        this.userOptions = msg.userOptions ?? DEFAULT_USER_OPTIONS;
        this.renderFrame();
        this.render();
        break;
      case 'sample':
        this.history.add(msg.point);
        this.last = msg.sample;
        if (msg.sample.userActivity) {
          this.usersPrev = this.usersLast;
          this.usersLast = msg.sample;
        }
        this.warnings = msg.warnings;
        this.render();
        break;
      case 'paused':
        this.paused = msg.paused;
        this.renderFrame();
        this.render();
        break;
      case 'interval': {
        this.interval = msg.seconds;
        // keep the toolbar (and the keyboard focus on the list); rebuild it only for a value the list does not offer
        const select = this.header?.querySelector<HTMLSelectElement>('#refresh');
        if (select && [...select.options].some((o) => o.value === String(msg.seconds))) select.value = String(msg.seconds);
        else this.renderFrame();
        this.render();
        break;
      }
      case 'topTables': {
        this.topTables = msg.count;
        const select = this.header?.querySelector<HTMLSelectElement>('#top');
        if (select && [...select.options].some((o) => o.value === String(msg.count))) select.value = String(msg.count);
        else this.renderFrame();
        this.render();
        break;
      }
      case 'userOptions':
        this.userOptions = msg.options;
        this.syncUserOptions();
        this.render();
        break;
      case 'error':
        this.header.querySelector('.status')!.textContent = `⚠ ${msg.message}`;
        break;
    }
  }

  private renderFrame(): void {
    const tabs = h(
      'div',
      { className: 'tabs', role: 'tablist' },
      ...TABS.map(([id, label]) =>
        h('button', { role: 'tab', 'data-tab': id, 'aria-selected': id === this.tab ? 'true' : 'false', className: id === this.tab ? 'active' : undefined, onclick: () => this.setTab(id) }, label),
      ),
    );
    const windowSelect = h('select', { id: 'window', 'aria-label': 'Time window', onchange: (e: Event) => ((this.windowMs = Number((e.target as HTMLSelectElement).value)), this.render()) });
    for (const [label, ms] of WINDOWS) windowSelect.append(h('option', { value: ms, text: label }));
    windowSelect.value = String(this.windowMs);
    // the interval of the settings may be one that is not offered
    const choices = [...new Set([...REFRESH_CHOICES, this.interval])].sort((a, b) => a - b);
    const refreshSelect = h('select', {
      id: 'refresh',
      'aria-label': 'Refresh interval',
      title: 'Refresh interval: seconds between two samples',
      onchange: (e: Event) => this.host.postMessage({ type: 'interval', seconds: Number((e.target as HTMLSelectElement).value) }),
    });
    for (const s of choices) refreshSelect.append(h('option', { value: s, text: `every ${refreshLabel(s)}` }));
    refreshSelect.value = String(this.interval);
    const tops = [...new Set([...TOP_TABLES_CHOICES, this.topTables])].sort((a, b) => a - b);
    const topSelect = h('select', {
      id: 'top',
      'aria-label': 'Tables per chart',
      title: 'Number of tables in each chart',
      onchange: (e: Event) => this.host.postMessage({ type: 'topTables', count: Number((e.target as HTMLSelectElement).value) }),
    });
    for (const n of tops) topSelect.append(h('option', { value: n, text: `top ${n}` }));
    topSelect.value = String(this.topTables);
    const groupSelect = h('select', {
      id: 'groupBy',
      'aria-label': 'Group users by',
      title: 'One bar per connection, or the connections added up per user name, machine or client type',
      onchange: (e: Event) => this.setUserOptions({ groupBy: (e.target as HTMLSelectElement).value as GroupBy }),
    });
    for (const g of GROUP_BY) groupSelect.append(h('option', { value: g, text: `by ${GROUP_BY_LABELS[g].toLowerCase()}` }));
    const rateSelect = h('select', {
      id: 'rate',
      'aria-label': 'Totals or per second',
      title: 'Totals since each connection started, or per second between the last two samples',
      onchange: (e: Event) => this.setUserOptions({ rate: (e.target as HTMLSelectElement).value === 'rate' }),
    });
    rateSelect.append(h('option', { value: 'total', text: 'totals' }), h('option', { value: 'rate', text: 'per second' }));
    const snapshots = h('input', {
      type: 'checkbox',
      id: 'snapshots',
      onchange: (e: Event) => this.setUserOptions({ snapshots: (e.target as HTMLInputElement).checked }),
    });
    const userBox = h(
      'span',
      { className: 'user-options', id: 'user-options' },
      groupSelect,
      rateSelect,
      h('label', { title: 'Also show the locks held now and the oldest open transaction per user' }, snapshots, 'Locks & transactions'),
    );
    this.header = h(
      'div',
      { id: 'toolbar' },
      h('strong', { text: this.title }),
      h('span', { className: 'status', 'aria-live': 'polite' }),
      h('span', { className: 'spacer' }),
      windowSelect,
      userBox,
      topSelect,
      refreshSelect,
      h('button', { id: 'pause', onclick: () => this.host.postMessage({ type: 'pause', paused: !this.paused }) }, this.paused ? '▶ Resume' : '❚❚ Pause'),
      h('button', { id: 'export', title: 'Export the samples as CSV', onclick: () => this.host.postMessage({ type: 'export' }) }, 'Export CSV'),
    );
    this.content = h('div', { id: 'content' });
    // a sample redraws the page: not between the press and the release of a click, or the click is lost
    this.content.addEventListener('pointerdown', () => (this.pressed = true));
    const release = () => {
      if (!this.pressed) return;
      this.pressed = false;
      // after the click event of this release
      if (this.deferred) setTimeout(() => ((this.deferred = false), this.render()), 0);
    };
    this.content.addEventListener('pointerup', release);
    this.content.addEventListener('pointerleave', release);
    this.root.replaceChildren(this.header, tabs, this.content);
    this.root.classList.toggle('paused', this.paused);
    this.syncUserOptions();
    this.toolbarForTab();
  }

  /** The time window only applies to the charts, the top N to the table and user activity */
  private toolbarForTab(): void {
    const win = this.header?.querySelector<HTMLElement>('#window');
    const top = this.header?.querySelector<HTMLElement>('#top');
    const users = this.header?.querySelector<HTMLElement>('#user-options');
    if (win) win.hidden = this.tab !== 'charts';
    if (top) top.hidden = this.tab !== 'tables' && this.tab !== 'userActivity';
    if (users) users.hidden = this.tab !== 'userActivity';
  }

  private syncUserOptions(): void {
    const o = this.userOptions;
    const group = this.header?.querySelector<HTMLSelectElement>('#groupBy');
    const rate = this.header?.querySelector<HTMLSelectElement>('#rate');
    const snap = this.header?.querySelector<HTMLInputElement>('#snapshots');
    if (group) group.value = o.groupBy;
    if (rate) rate.value = o.rate ? 'rate' : 'total';
    if (snap) snap.checked = o.snapshots;
  }

  /** Change an option of the User activity page (the extension confirms it with a userOptions message) */
  setUserOptions(o: Partial<UserOptions>): void {
    this.userOptions = { ...this.userOptions, ...o };
    this.host.postMessage({ type: 'userOptions', options: o });
    this.render();
  }

  /** Drill-down of the User activity page; undefined: back to all users */
  setDrill(d: Drill | undefined): void {
    this.drill = d;
    // the extension keeps the drill-down before the tab changes: the first sample of the page already has it
    this.host.postMessage({ type: 'drill', drill: d });
    if (this.tab !== 'userActivity') this.setTab('userActivity');
    else this.render();
  }

  setTab(tab: MonitorTab): void {
    this.tab = tab;
    this.host.postMessage({ type: 'tab', tab });
    for (const b of this.root.querySelectorAll<HTMLButtonElement>('.tabs button')) {
      b.classList.toggle('active', b.dataset.tab === tab);
      b.setAttribute('aria-selected', String(b.dataset.tab === tab));
    }
    this.toolbarForTab();
    this.render();
  }

  render(): void {
    if (!this.content) return;
    if (this.pressed) {
      this.deferred = true;
      return;
    }
    const st = this.last?.status;
    const up = this.last?.counters.upTime;
    const status = this.header.querySelector('.status')!;
    status.textContent = [
      this.paused ? 'paused' : `every ${refreshLabel(this.interval)}`,
      up !== undefined ? `up ${formatDuration(up)}` : '',
      `${this.history.points.length} samples`,
      ...this.warnings.map((w) => `⚠ ${w}`),
    ]
      .filter(Boolean)
      .join(' · ');
    status.classList.toggle('warning', this.warnings.length > 0);
    if (this.tab === 'charts') this.renderCharts();
    else if (this.tab === 'tables') this.renderTableActivity();
    else if (this.tab === 'userActivity') this.renderUserActivity();
    else this.renderTable(this.tab);
    void st;
  }

  private tiles(): HTMLElement {
    const p = this.history.last;
    const tile = (label: string, value: string, warn = false) => h('div', { className: 'tile' + (warn ? ' warn' : '') }, h('div', { className: 'value', text: value }), h('div', { className: 'label', text: label }));
    const v = (id: MetricId) => (p?.values[id] == null ? '–' : formatValue(p.values[id]!) + (METRICS[id].unit === '/s' ? '' : METRICS[id].unit));
    const th = this.thresholds;
    return h(
      'div',
      { className: 'tiles' },
      tile('commits / s', v('commits')),
      tile('record reads / s', v('recReads')),
      tile('buffer hits', v('bufferHit'), th.bufferHitMin !== undefined && (p?.values.bufferHit ?? 100) < th.bufferHitMin),
      tile('users', v('users')),
      tile('open transactions', v('openTransactions')),
      tile('lock table used', v('lockTableUse'), th.lockTableMax !== undefined && (p?.values.lockTableUse ?? 0) > th.lockTableMax),
    );
  }

  renderCharts(): void {
    const points = this.history.window(this.windowMs);
    const last = points[points.length - 1]?.t ?? Date.now();
    // the window starts at the first sample while there is less history than the window
    const first = points[0]?.t ?? last - 60_000;
    const from = this.windowMs ? Math.max(first, last - this.windowMs) : first;
    const grid = h('div', { className: 'charts' });
    for (const c of CHARTS) {
      const series = c.metrics.map((id, i) => ({ label: METRICS[id].label, color: SERIES_COLORS[i], points: points.map((p) => ({ t: p.t, v: p.values[id] ?? null })) }));
      const threshold =
        c.id === 'buffers' && this.thresholds.bufferHitMin !== undefined
          ? { value: this.thresholds.bufferHitMin, label: `hits ≥ ${this.thresholds.bufferHitMin}%` }
          : c.id === 'locks' && this.thresholds.lockTableMax !== undefined
            ? { value: this.thresholds.lockTableMax, label: `lock table ≤ ${this.thresholds.lockTableMax}%` }
            : undefined;
      const unit = c.percent ? '%' : METRICS[c.metrics[0]].unit;
      grid.append(this.card(c.id, c.title, series, renderChart(series, { from, to: last, percent: c.percent, unit, threshold })));
    }
    // storage areas: one series per area
    const areaNames = [...new Set(points.flatMap((p) => Object.keys(p.areas)))].sort();
    const areaSeries = areaNames.map((a, i) => ({ label: a, color: SERIES_COLORS[i % SERIES_COLORS.length], points: points.map((p) => ({ t: p.t, v: p.areas[a] ?? null })) }));
    const areaThreshold = this.thresholds.areaMax !== undefined ? { value: this.thresholds.areaMax, label: `≤ ${this.thresholds.areaMax}%` } : undefined;
    const areaCard = this.card('areas', 'Storage areas used (fixed extents)', areaSeries, renderChart(areaSeries, { from, to: last, percent: true, unit: '%', threshold: areaThreshold }));
    if (!areaNames.length) areaCard.append(h('div', { className: 'note', text: 'Every storage area has a variable extent: it grows, so it cannot be full.' }));
    grid.append(areaCard);
    this.content.replaceChildren(this.tiles(), grid);
  }

  private card(id: string, title: string, series: { label: string; color: string; points: { v: number | null }[] }[], chart: SVGSVGElement): HTMLElement {
    const legend = h(
      'div',
      { className: 'legend' },
      ...series.map((s) => {
        const lastV = [...s.points].reverse().find((p) => p.v !== null)?.v;
        const sw = h('span', { className: 'swatch' });
        sw.style.background = s.color;
        return h('span', { className: 'item' }, sw, `${s.label} `, h('b', { text: lastV == null ? '–' : formatValue(lastV) }));
      }),
    );
    return h('section', { className: 'card', 'data-chart': id }, h('h3', { text: title }), legend, chart);
  }

  /** Top N tables per counter since the database started, one bar chart each */
  renderTableActivity(): void {
    const s = this.last;
    if (!s?.tables) {
      this.content.replaceChildren(h('div', { className: 'note', text: s && !s.tableRange ? 'Waiting for the table statistics…' : 'Waiting for the first sample…' }));
      return;
    }
    const start = s.status.startTime ? String(s.status.startTime) : undefined;
    const info = h('div', {
      className: 'activity-info',
      text: `Totals since the database started${start ? ` (${start})` : ''} · top ${this.topTables} tables per chart · click a bar to open the table`,
    });
    const advice = rangeAdvice(s.tableRange);
    const grid = h('div', { className: 'table-activity' });
    TABLE_COUNTERS.forEach((c, i) => {
      const bars = rankTables(s.tables, c, this.topTables).map((t) => ({ label: t.name, value: t.value }));
      const total = (s.tables ?? []).reduce((sum, t) => sum + Number(t[c] ?? 0), 0);
      const chart = renderBarChart(bars, {
        color: SERIES_COLORS[i],
        label: TABLE_COUNTER_LABELS[c],
        empty: `No ${TABLE_COUNTER_LABELS[c].toLowerCase()} since the database started`,
        onSelect: (table) => this.host.postMessage({ type: 'openTable', table }),
        secondary: {
          text: 'users',
          title: 'Users of the table',
          onSelect: (table) => {
            const t = s.tables?.find((x) => x.name === table);
            if (t) this.setDrill({ kind: 'table', table: t.name, num: t.num });
          },
        },
      });
      grid.append(
        h('section', { className: 'card', 'data-chart': `tables-${c}` }, h('h3', { text: TABLE_COUNTER_LABELS[c] }), h('div', { className: 'legend' }, 'total ', h('b', { text: formatValue(total) })), chart),
      );
    });
    this.content.replaceChildren(info, ...(advice ? [h('div', { className: 'range-warning', role: 'status', text: `⚠ ${advice}` })] : []), grid);
  }

  /** Top N users (or groups) per counter, since each connection started or per second; drill-down to tables / users */
  renderUserActivity(): void {
    const cur = this.usersLast;
    if (!cur?.userActivity) {
      this.content.replaceChildren(h('div', { className: 'note', text: 'Waiting for the user statistics…' }));
      return;
    }
    const o = this.userOptions;
    const d = this.drill;
    const parts: HTMLElement[] = [];
    if (d) {
      parts.push(
        h(
          'div',
          { className: 'breadcrumb', role: 'navigation', 'aria-label': 'Drill-down' },
          h('button', { id: 'all-users', onclick: () => this.setDrill(undefined) }, '← All users'),
          h('span', { text: '›' }),
          h('strong', { text: d.kind === 'users' ? `Tables of ${d.label}` : `Users of table ${d.table}` }),
        ),
      );
    }
    const rates = o.rate ? userRates(this.usersPrev, cur) : undefined;
    const how = o.rate ? (rates ? `Per second over the last ${Math.round(rates.seconds)} s` : 'Per second') : 'Totals since each connection started';
    const action = d?.kind === 'users' ? 'click a bar to open the table' : 'click a bar to see the tables of that user';
    parts.push(h('div', { className: 'activity-info', text: `${how} · by ${GROUP_BY_LABELS[o.groupBy].toLowerCase()} · top ${this.topTables} per chart · ${action}` }));
    const advice = rangeAdvice(cur.tableRange);
    if (advice) parts.push(h('div', { className: 'range-warning', role: 'status', text: `⚠ ${advice}` }));
    const waiting = (text: string) => this.content.replaceChildren(...parts, h('div', { className: 'note', text }));
    if (o.rate && !rates) return waiting('Per second: waiting for the next sample…');
    if (d && cur.drill !== drillKey(d)) return waiting('Loading…');
    const users = rates?.users ?? cur.userActivity;
    const userTables = rates ? rates.userTables : cur.userTables;
    if (d && !userTables) return waiting('Per second: waiting for the next sample…');
    const unit = o.rate ? '/s' : '';
    const legend = (total: number, snapshot = false) =>
      h('div', { className: 'legend' }, snapshot ? 'now ' : 'total ', h('b', { text: formatValue(total) + (snapshot ? '' : unit) }), snapshot || o.rate ? '' : ' since connection');
    const grid = h('div', { className: 'table-activity' });

    if (d?.kind === 'users') {
      const tables = tablesOfUsers(userTables, d.usrs);
      TABLE_COUNTERS.forEach((c, i) => {
        const bars = rankTables(tables, c, this.topTables).map((t) => ({ label: t.name, value: t.value }));
        const total = tables.reduce((sum, t) => sum + Number(t[c] ?? 0), 0);
        const chart = renderBarChart(bars, { color: SERIES_COLORS[i], label: TABLE_COUNTER_LABELS[c], empty: 'No activity', onSelect: (table) => this.host.postMessage({ type: 'openTable', table }) });
        grid.append(h('section', { className: 'card', 'data-chart': `user-tables-${c}` }, h('h3', { text: TABLE_COUNTER_LABELS[c] }), legend(total), chart));
      });
      this.content.replaceChildren(...parts, grid);
      return;
    }

    const groups = d?.kind === 'table' ? usersOfTable(userTables, users, d.num, o.groupBy) : groupUsers(users, o.groupBy);
    // the snapshots are values of now, never rates
    const snapshotGroups = groupUsers(cur.userActivity, o.groupBy);
    const detail = (g: UserGroup, counter: string): string => {
      const hits = counter === 'dbAccess' || counter === 'dbReads' ? hitRate(g) : undefined;
      return [
        hits !== undefined ? `buffer hits ${hits}%` : '',
        o.groupBy === 'connection' ? (g.loginTime ? `connected ${g.loginTime}` : '') : `${g.connections} connection${g.connections === 1 ? '' : 's'}`,
      ]
        .filter(Boolean)
        .join(' · ');
    };
    const counters = d ? TABLE_COUNTERS : [...USER_COUNTERS, ...(o.snapshots ? SNAPSHOT_COUNTERS : [])];
    counters.forEach((c, i) => {
      const snapshot = (SNAPSHOT_COUNTERS as readonly string[]).includes(c);
      const of = snapshot ? snapshotGroups : groups;
      const bars = rankBy(of, (g) => g[c], this.topTables).map((r) => ({ label: r.label, value: r.value, detail: detail(r.item, c) }));
      const total = of.reduce((sum, g) => (c === 'transaction' ? Math.max(sum, Number(g[c] ?? 0)) : sum + Number(g[c] ?? 0)), 0);
      const chart = renderBarChart(bars, {
        color: SERIES_COLORS[i % SERIES_COLORS.length],
        label: USER_COUNTER_LABELS[c],
        empty: c === 'locks' ? 'No record locked' : c === 'transaction' ? 'No open transaction' : 'No activity',
        hint: 'see the tables of this user',
        onSelect: (label) => {
          const g = of.find((x) => x.label === label);
          if (g) this.setDrill({ kind: 'users', label: g.label, usrs: g.usrs });
        },
      });
      const head = c === 'transaction' ? h('div', { className: 'legend' }, 'oldest ', h('b', { text: `${formatValue(total)} s` })) : legend(total, snapshot);
      grid.append(h('section', { className: 'card', 'data-chart': `users-${c}` }, h('h3', { text: USER_COUNTER_LABELS[c] }), head, chart));
    });
    this.content.replaceChildren(...parts, grid);
  }

  renderTable(tab: MonitorTab): void {
    const s = this.last;
    const columns: Record<Exclude<MonitorTab, 'charts' | 'tables' | 'userActivity'>, [string, string][]> = {
      users: [['usr', 'Usr'], ['name', 'Name'], ['type', 'Type'], ['clientType', 'Client'], ['pid', 'PID'], ['device', 'Device'], ['ip', 'IP'], ['loginTime', 'Login'], ['wait', 'Wait'], ['transactions', 'Trans']],
      locks: [['usr', 'Usr'], ['name', 'Name'], ['tableName', 'Table'], ['recid', 'RECID'], ['type', 'Type'], ['flags', 'Flags']],
      transactions: [['id', 'Trans'], ['usr', 'Usr'], ['state', 'State'], ['startTime', 'Started'], ['duration', 'Duration (s)']],
      areas: [['num', '#'], ['name', 'Area'], ['type', 'Type'], ['extents', 'Extents'], ['totalBlocks', 'Blocks'], ['hiWater', 'High water'], ['used', 'Used %'], ['grows', 'Grows']],
      params: [['name', 'Parameter'], ['value', 'Value'], ['description', 'Description']],
    };
    const cols = columns[tab as Exclude<MonitorTab, 'charts' | 'tables' | 'userActivity'>];
    let rows = ((s?.[tab as keyof MonitorSample] as Record<string, unknown>[] | undefined) ?? []).map((r) => ({ ...r }));
    if (tab === 'areas')
      rows = rows.map((r) => ({ ...r, used: Number(r.totalBlocks) ? Math.round((Number(r.hiWater) / Number(r.totalBlocks)) * 1000) / 10 : 0, grows: r.variable ? 'variable extent' : 'fixed' }));
    const table = h(
      'table',
      { className: 'vst', 'data-tab': tab },
      h('thead', {}, h('tr', {}, ...cols.map(([, label]) => h('th', { text: label })))),
      h(
        'tbody',
        {},
        ...(rows.length
          ? rows.map((r) => h('tr', {}, ...cols.map(([k]) => h('td', { className: typeof r[k] === 'number' ? 'num' : undefined, text: r[k] === null || r[k] === undefined ? '' : String(r[k]) }))))
          : [h('tr', {}, h('td', { colspan: cols.length, className: 'empty', text: s ? 'None' : 'Waiting for the first sample…' }))]),
      ),
    );
    this.content.replaceChildren(table);
  }
}
