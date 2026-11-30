// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';
import type { FromMonitor } from '../../src/monitor/messages';
import { DEFAULT_THRESHOLDS, toPoint } from '../../src/monitor/metrics';
import type { MonitorSample, UserActivity, UserTableActivity } from '../../src/monitor/types';
import {
  DEFAULT_USER_OPTIONS,
  drillKey,
  drillParams,
  groupLabel,
  groupUsers,
  hitRate,
  parseDrill,
  parseUserOptions,
  rankBy,
  tablesOfUsers,
  userRates,
  usersOfTable,
  usersToCsv,
} from '../../src/monitor/userActivity';
import { renderBarChart } from '../../webview/barChart';
import { MonitorView } from '../../webview/monitorView';

function user(usr: number, name: string, o: Partial<UserActivity> = {}): UserActivity {
  return {
    usr,
    name,
    type: 'REMC',
    clientType: 'ABL',
    ip: '10.0.0.1',
    device: 'batch',
    pid: 1000 + usr,
    loginTime: 'Sat Nov 28 08:00:00 2026',
    userMisc: null,
    self: false,
    reads: 0,
    creates: 0,
    updates: 0,
    deletes: 0,
    dbAccess: 0,
    dbReads: 0,
    dbWrites: 0,
    ...o,
  };
}

const users: UserActivity[] = [
  user(5, 'alice', { reads: 9000, creates: 10, dbAccess: 20000, dbReads: 2000, ip: '10.0.0.1' }),
  user(6, 'bob', { reads: 4000, updates: 7, dbAccess: 5000, dbReads: 50, ip: '10.0.0.2', clientType: 'SQLC' }),
  user(7, 'alice', { reads: 1000, deletes: 2, dbAccess: 1000, dbReads: 1000, ip: '10.0.0.2' }),
  user(2, 'monitor', { self: true, type: 'SELF', ip: null, device: 'CON:' }),
];

const userTables: UserTableActivity[] = [
  { usr: 5, num: 2, name: 'Customer', reads: 6000, creates: 10, updates: 0, deletes: 0 },
  { usr: 5, num: 4, name: 'Order', reads: 3000, creates: 0, updates: 0, deletes: 0 },
  { usr: 7, num: 2, name: 'Customer', reads: 1000, creates: 0, updates: 0, deletes: 2 },
  { usr: 6, num: 2, name: 'Customer', reads: 4000, creates: 0, updates: 7, deletes: 0 },
];

describe('user activity: grouping', () => {
  it('labels a connection, a user name, a machine and a client type', () => {
    expect(groupLabel(users[0], 'connection')).toBe('alice #5');
    expect(groupLabel(users[3], 'connection')).toBe('monitor #2 (this monitor)');
    expect(groupLabel(user(9, ''), 'name')).toBe('(no name)');
    expect(groupLabel(users[3], 'machine')).toBe('CON:');
    expect(groupLabel(user(9, 'x', { ip: null, device: null }), 'machine')).toBe('(local)');
    expect(groupLabel(users[1], 'clientType')).toBe('SQLC');
    expect(groupLabel(user(9, 'x', { clientType: null, type: 'SELF' }), 'clientType')).toBe('SELF');
  });

  it('adds up the connections of a group', () => {
    const byName = groupUsers(users, 'name');
    expect(byName.map((g) => g.label)).toEqual(['alice', 'bob', 'monitor']);
    expect(byName[0]).toMatchObject({ usrs: [5, 7], connections: 2, reads: 10000, creates: 10, deletes: 2, dbAccess: 21000, dbReads: 3000 });
    const byMachine = groupUsers(users, 'machine');
    expect(byMachine.find((g) => g.label === '10.0.0.2')).toMatchObject({ usrs: [6, 7], reads: 5000 });
    expect(groupUsers(undefined, 'name')).toEqual([]);
  });

  it('keeps the sum of the locks and the oldest transaction of a group', () => {
    const g = groupUsers([user(1, 'a', { locks: 3, transaction: 10 }), user(2, 'a', { locks: 4, transaction: 50 }), user(3, 'a', { locks: 0 })], 'name')[0];
    expect(g).toMatchObject({ locks: 7, transaction: 50 });
    expect(groupUsers([user(1, 'a')], 'name')[0].locks).toBeUndefined();
  });

  it('keeps the earliest login of a group', () => {
    const g = groupUsers([user(1, 'a', { loginTime: '2026-11-28T09:00:00Z' }), user(2, 'a', { loginTime: '2026-11-28T08:00:00Z' })], 'name')[0];
    expect(g.loginTime).toBe('2026-11-28T08:00:00Z');
  });

  it('computes the buffer hit rate', () => {
    expect(hitRate({ dbAccess: 20000, dbReads: 2000 })).toBe(90);
    expect(hitRate({ dbAccess: 1000, dbReads: 1000 })).toBe(0);
    expect(hitRate({ dbAccess: 0, dbReads: 0 })).toBeUndefined();
    expect(hitRate({ dbAccess: null, dbReads: null })).toBeUndefined();
    // more disk reads than accesses (counters read at slightly different moments): never below 0
    expect(hitRate({ dbAccess: 10, dbReads: 20 })).toBe(0);
  });

  it('ranks the groups, highest first, ties by label, zeros left out', () => {
    const groups = groupUsers(users, 'connection');
    expect(rankBy(groups, (g) => g.reads, 15).map((r) => `${r.label}=${r.value}`)).toEqual(['alice #5=9000', 'bob #6=4000', 'alice #7=1000']);
    expect(rankBy(groups, (g) => g.reads, 1).map((r) => r.label)).toEqual(['alice #5']);
    expect(rankBy([{ label: 'b' }, { label: 'a' }], () => 5, 15).map((r) => r.label)).toEqual(['a', 'b']);
    expect(rankBy(groups, (g) => g.locks, 15)).toEqual([]);
  });
});

describe('user activity: options and drill-down', () => {
  it('accepts valid options only', () => {
    expect(parseUserOptions({ groupBy: 'machine' }, DEFAULT_USER_OPTIONS)).toEqual({ groupBy: 'machine', rate: false, snapshots: false });
    expect(parseUserOptions({ rate: true, snapshots: true }, DEFAULT_USER_OPTIONS)).toEqual({ groupBy: 'connection', rate: true, snapshots: true });
    expect(parseUserOptions({ groupBy: 'table' }, DEFAULT_USER_OPTIONS)).toBeUndefined();
    expect(parseUserOptions({ rate: 'yes' }, DEFAULT_USER_OPTIONS)).toBeUndefined();
    expect(parseUserOptions(null, DEFAULT_USER_OPTIONS)).toBeUndefined();
  });

  it('accepts a drill-down to users or to a table, with whole numbers', () => {
    expect(parseDrill({ kind: 'users', label: 'alice', usrs: [5, 7] })).toEqual({ kind: 'users', label: 'alice', usrs: [5, 7] });
    expect(parseDrill({ kind: 'table', table: 'Customer', num: 2 })).toEqual({ kind: 'table', table: 'Customer', num: 2 });
    expect(parseDrill({ kind: 'users', label: 'x', usrs: [] })).toBeUndefined();
    expect(parseDrill({ kind: 'users', label: 'x', usrs: ['5; drop'] })).toBeUndefined();
    expect(parseDrill({ kind: 'users', label: 'x', usrs: [1.5] })).toBeUndefined();
    expect(parseDrill({ kind: 'table', table: 'x', num: 0 })).toBeUndefined();
    expect(parseDrill(undefined)).toBeUndefined();
  });

  it('turns a drill-down into the parameters of the sample and a key', () => {
    expect(drillParams({ kind: 'users', label: 'a', usrs: [7, 5] })).toEqual({ drillUsers: '7,5' });
    expect(drillParams({ kind: 'table', table: 'Customer', num: 2 })).toEqual({ drillTable: 2 });
    expect(drillParams(undefined)).toEqual({});
    expect(drillKey({ kind: 'users', label: 'a', usrs: [7, 5] })).toBe(drillKey({ kind: 'users', label: 'b', usrs: [5, 7] }));
    expect(drillKey({ kind: 'table', table: 'Customer', num: 2 })).toBe('table:2');
    expect(drillKey(undefined)).toBe('');
  });

  it('adds up the tables of a group of connections', () => {
    const t = tablesOfUsers(userTables, [5, 7]);
    expect(t.find((x) => x.name === 'Customer')).toMatchObject({ num: 2, reads: 7000, creates: 10, deletes: 2 });
    expect(t.find((x) => x.name === 'Order')).toMatchObject({ reads: 3000 });
    expect(tablesOfUsers(userTables, [99])).toEqual([]);
  });

  it('lists the users of a table, grouped', () => {
    const byConn = usersOfTable(userTables, users, 2, 'connection');
    expect(byConn.map((g) => `${g.label}=${g.reads}`)).toEqual(['alice #5=6000', 'alice #7=1000', 'bob #6=4000']);
    const byName = usersOfTable(userTables, users, 2, 'name');
    expect(byName.map((g) => `${g.label}=${g.reads}`)).toEqual(['alice=7000', 'bob=4000']);
    // a disconnected user (not in the user list) is left out
    expect(usersOfTable([{ usr: 42, num: 2, name: 'Customer', reads: 1, creates: 0, updates: 0, deletes: 0 }], users, 2, 'name')).toEqual([]);
  });
});

function at(sec: number, list: UserActivity[], extra: Partial<MonitorSample> = {}): MonitorSample {
  return { time: new Date(Date.parse('2026-11-28T10:00:00Z') + sec * 1000).toISOString(), db: 's2k', counters: {}, status: {}, userActivity: list, ...extra };
}

describe('user activity: per second', () => {
  it('computes the rates of the connections present in both samples', () => {
    const a = at(0, [user(5, 'alice', { reads: 1000, dbAccess: 100 }), user(6, 'bob', { reads: 50 })]);
    const b = at(10, [user(5, 'alice', { reads: 3000, dbAccess: 600 }), user(6, 'bob', { reads: 50 }), user(8, 'new', { reads: 99999 })]);
    const r = userRates(a, b)!;
    expect(r.seconds).toBe(10);
    expect(r.users.map((u) => `${u.name}=${u.reads}`)).toEqual(['alice=200', 'bob=0']);
    expect(r.users[0].dbAccess).toBe(50);
  });

  it('skips a reused user number (another login) and takes a counter that went down as 0', () => {
    const a = at(0, [user(5, 'alice', { reads: 1000 }), user(6, 'bob', { reads: 500 })]);
    const b = at(5, [user(5, 'carol', { reads: 10 }), user(6, 'bob', { reads: 100 })]);
    const r = userRates(a, b)!;
    expect(r.users.map((u) => u.name)).toEqual(['bob']);
    expect(r.users[0].reads).toBe(0);
  });

  it('keeps the snapshots as values of now', () => {
    const r = userRates(at(0, [user(5, 'a', { locks: 3 })]), at(5, [user(5, 'a', { locks: 4, transaction: 9 })]))!;
    expect(r.users[0]).toMatchObject({ locks: 4, transaction: 9 });
  });

  it('needs two samples with user activity, in time order', () => {
    expect(userRates(undefined, at(5, users))).toBeUndefined();
    expect(userRates(at(5, users), at(5, users))).toBeUndefined();
    expect(userRates({ ...at(0, users), userActivity: undefined }, at(5, users))).toBeUndefined();
  });

  it('computes the drill-down rates only for two samples of the same drill-down', () => {
    const rowsA: UserTableActivity[] = [{ usr: 5, num: 2, name: 'Customer', reads: 100, creates: 0, updates: 0, deletes: 0 }];
    const rowsB: UserTableActivity[] = [
      { usr: 5, num: 2, name: 'Customer', reads: 300, creates: 0, updates: 0, deletes: 0 },
      // no row in the first sample: it had no activity then
      { usr: 5, num: 4, name: 'Order', reads: 40, creates: 0, updates: 0, deletes: 0 },
    ];
    const a = at(0, [user(5, 'a')], { userTables: rowsA, drill: 'users:5' });
    const b = at(2, [user(5, 'a')], { userTables: rowsB, drill: 'users:5' });
    expect(userRates(a, b)!.userTables!.map((t) => `${t.name}=${t.reads}`)).toEqual(['Customer=100', 'Order=20']);
    expect(userRates({ ...a, drill: 'table:2' }, b)!.userTables).toBeUndefined();
  });
});

describe('user activity: CSV', () => {
  it('writes one row per connection, quoting when needed', () => {
    const csv = usersToCsv([user(6, 'b,c', { locks: 1 }), user(5, 'a', { userMisc: 'say "hi"' })]);
    const lines = csv.trimEnd().split('\r\n');
    expect(lines[0]).toBe('usr,name,type,clientType,ip,device,pid,loginTime,userMisc,reads,creates,updates,deletes,dbAccess,dbReads,dbWrites,locks,transaction');
    expect(lines[1]).toMatch(/^5,a,REMC,ABL,10\.0\.0\.1,batch,1005,Sat Nov 28 08:00:00 2026,"say ""hi""",0,/);
    expect(lines[2]).toMatch(/^6,"b,c",.*,1,$/);
  });
});

describe('bar chart: details and second action', () => {
  it('adds the detail to the tooltip and runs the second action without the first one', () => {
    const picked: string[] = [];
    const chart = renderBarChart([{ label: 'alice #5', value: 10, detail: 'buffer hits 90%' }], {
      color: 'red',
      label: 'Reads',
      hint: 'see the tables of this user',
      onSelect: (l) => picked.push(`open ${l}`),
      secondary: { text: 'users', title: 'Users of the table', onSelect: (l) => picked.push(`users ${l}`) },
    });
    const row = chart.querySelector<HTMLElement>('.bar-row')!;
    expect(row.title).toBe('alice #5: 10 · buffer hits 90% — click to see the tables of this user');
    expect(row.getAttribute('aria-label')).toBe('alice #5: 10, buffer hits 90%');
    const btn = row.querySelector<HTMLButtonElement>('.bar-action')!;
    expect(btn.getAttribute('aria-label')).toBe('Users of the table: alice #5');
    btn.click();
    expect(picked).toEqual(['users alice #5']);
    row.click();
    expect(picked).toEqual(['users alice #5', 'open alice #5']);
  });
});

describe('User activity page of the monitor', () => {
  let sent: FromMonitor[];
  let view: MonitorView;
  beforeEach(() => {
    sent = [];
    document.body.innerHTML = '<div id="app" data-view="monitor"></div>';
    view = new MonitorView(document.getElementById('app')!, { postMessage: (m) => sent.push(m) });
    view.receive({ type: 'init', title: 's2k', db: 's2k', intervalSeconds: 5, historyMinutes: 60, thresholds: DEFAULT_THRESHOLDS, points: [], paused: false, topTables: 15, userOptions: DEFAULT_USER_OPTIONS });
  });
  const feed = (s: MonitorSample) => view.receive({ type: 'sample', point: toPoint(undefined, s), sample: s, warnings: [] });
  const bars = (chart: string) => [...document.querySelectorAll(`.card[data-chart="${chart}"] .bar-label`)].map((e) => e.textContent);
  const titles = () => [...document.querySelectorAll('.table-activity .card h3')].map((e) => e.textContent);

  it('shows the charts per connection, totals since each connection started', () => {
    view.setTab('userActivity');
    expect(sent.pop()).toEqual({ type: 'tab', tab: 'userActivity' });
    expect(document.querySelector('#content .note')!.textContent).toBe('Waiting for the user statistics…');
    feed(at(0, users));
    expect(titles()).toEqual(['Record reads', 'Records created', 'Records updated', 'Records deleted', 'Database accesses', 'Disk reads']);
    expect(bars('users-reads')).toEqual(['alice #5', 'bob #6', 'alice #7']);
    expect(bars('users-dbReads')).toEqual(['alice #5', 'alice #7', 'bob #6']);
    expect(document.querySelector('.card[data-chart="users-reads"] .legend')!.textContent).toBe('total 14k since connection');
    expect(document.querySelector<HTMLElement>('.card[data-chart="users-dbAccess"] .bar-row[data-label="alice #5"]')!.title).toMatch(/buffer hits 90% · connected Sat Nov 28/);
    expect(document.querySelector('.activity-info')!.textContent).toMatch(/^Totals since each connection started · by connection · top 15 per chart/);
  });

  it('shows the toolbar of the page only on that page', () => {
    const box = document.getElementById('user-options')!;
    const top = document.getElementById('top')!;
    expect([box.hidden, top.hidden]).toEqual([true, true]);
    view.setTab('userActivity');
    expect([box.hidden, top.hidden]).toEqual([false, false]);
    view.setTab('tables');
    expect([box.hidden, top.hidden]).toEqual([true, false]);
  });

  it('groups by user name from the toolbar', () => {
    view.setTab('userActivity');
    feed(at(0, users));
    const group = document.getElementById('groupBy') as HTMLSelectElement;
    group.value = 'name';
    group.dispatchEvent(new Event('change'));
    expect(sent.pop()).toEqual({ type: 'userOptions', options: { groupBy: 'name' } });
    expect(bars('users-reads')).toEqual(['alice', 'bob']);
    expect(document.querySelector<HTMLElement>('.card[data-chart="users-reads"] .bar-row[data-label="alice"]')!.title).toMatch(/2 connections/);
  });

  it('shows per-second rates from the second sample on', () => {
    view.setTab('userActivity');
    const rate = document.getElementById('rate') as HTMLSelectElement;
    rate.value = 'rate';
    rate.dispatchEvent(new Event('change'));
    expect(sent.pop()).toEqual({ type: 'userOptions', options: { rate: true } });
    feed(at(0, [user(5, 'alice', { reads: 1000 })]));
    expect(document.querySelector('#content .note')!.textContent).toBe('Per second: waiting for the next sample…');
    feed(at(5, [user(5, 'alice', { reads: 6000 })]));
    expect(document.querySelector('.activity-info')!.textContent).toMatch(/^Per second over the last 5 s/);
    expect(document.querySelector('.card[data-chart="users-reads"] .bar-value')!.textContent).toBe('1000');
    expect(document.querySelector('.card[data-chart="users-reads"] .legend')!.textContent).toBe('total 1000/s');
  });

  it('adds the locks and transaction charts only when switched on', () => {
    view.setTab('userActivity');
    feed(at(0, [user(5, 'alice', { reads: 1, locks: 12, transaction: 300 }), user(6, 'bob', { reads: 1, locks: 0 })]));
    expect(titles()).not.toContain('Locks held now');
    const snap = document.getElementById('snapshots') as HTMLInputElement;
    snap.checked = true;
    snap.dispatchEvent(new Event('change'));
    expect(sent.pop()).toEqual({ type: 'userOptions', options: { snapshots: true } });
    expect(titles().slice(-2)).toEqual(['Locks held now', 'Oldest open transaction (s)']);
    expect(bars('users-locks')).toEqual(['alice #5']);
    expect(document.querySelector('.card[data-chart="users-transaction"] .legend')!.textContent).toBe('oldest 300 s');
    // the setting of the extension wins
    view.receive({ type: 'userOptions', options: { ...DEFAULT_USER_OPTIONS, snapshots: false } });
    expect(snap.checked).toBe(false);
    expect(titles()).not.toContain('Locks held now');
  });

  it('drills down to the tables of a user and back', () => {
    view.setTab('userActivity');
    feed(at(0, users));
    sent.length = 0;
    document.querySelector<HTMLElement>('.card[data-chart="users-reads"] .bar-row[data-label="alice #5"]')!.click();
    expect(sent).toEqual([{ type: 'drill', drill: { kind: 'users', label: 'alice #5', usrs: [5] } }]);
    expect(document.querySelector('.breadcrumb')!.textContent).toBe('← All users›Tables of alice #5');
    expect(document.querySelector('#content .note')!.textContent).toBe('Loading…');
    feed(at(5, users, { userTables, drill: 'users:5' }));
    expect(titles()).toEqual(['Record reads', 'Records created', 'Records updated', 'Records deleted']);
    expect(bars('user-tables-reads')).toEqual(['Customer', 'Order']);
    sent.length = 0;
    document.querySelector<HTMLElement>('.card[data-chart="user-tables-reads"] .bar-row[data-label="Order"]')!.click();
    expect(sent).toEqual([{ type: 'openTable', table: 'Order' }]);
    document.getElementById('all-users')!.click();
    expect(sent.pop()).toEqual({ type: 'drill', drill: undefined });
    expect(document.querySelector('.breadcrumb')).toBeNull();
  });

  it('opens the users of a table from the Tables page', () => {
    view.setTab('tables');
    feed({ ...at(0, users), tables: [{ num: 2, name: 'Customer', reads: 11000, creates: 10, updates: 7, deletes: 2 }] });
    sent.length = 0;
    document.querySelector<HTMLButtonElement>('.card[data-chart="tables-reads"] .bar-action')!.click();
    // the drill-down first: the first sample of the page has it
    expect(sent).toEqual([
      { type: 'drill', drill: { kind: 'table', table: 'Customer', num: 2 } },
      { type: 'tab', tab: 'userActivity' },
    ]);
    expect(document.querySelector('.breadcrumb')!.textContent).toBe('← All users›Users of table Customer');
    feed(at(5, users, { userTables, drill: 'table:2' }));
    expect(bars('users-reads')).toEqual(['alice #5', 'bob #6', 'alice #7']);
    expect(titles()).toEqual(['Record reads', 'Records created', 'Records updated', 'Records deleted']);
  });

  it('does not redraw between the press and the release of a click (the click would be lost)', async () => {
    view.setTab('userActivity');
    feed(at(0, users));
    const row = document.querySelector<HTMLElement>('.card[data-chart="users-reads"] .bar-row[data-label="alice #5"]')!;
    row.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    feed(at(1, [user(5, 'alice', { reads: 1 })]));
    expect(row.isConnected).toBe(true);
    sent.length = 0;
    row.dispatchEvent(new Event('pointerup', { bubbles: true }));
    row.click();
    expect(sent).toEqual([{ type: 'drill', drill: { kind: 'users', label: 'alice #5', usrs: [5] } }]);
    await new Promise((r) => setTimeout(r, 0));
    // the deferred sample is drawn after the release
    expect(document.querySelector('.breadcrumb')).not.toBeNull();
  });
});
