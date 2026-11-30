import * as assert from 'node:assert';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import type { MonitorPanel } from '../../../src/monitor/monitorPanel';
import type { PromonPlan } from '../../../src/monitor/promon';
import { getApi, waitFor } from './helpers';

const ws = process.env.DD_E2E_WORKSPACE!;

describe('Database monitor (PROMON) with charts', () => {
  let panel: MonitorPanel;
  let sessionId: string;
  const cfg = () => vscode.workspace.getConfiguration('ablDbManager.monitor');

  before(async () => {
    // the CSV exports go there (also when this suite runs alone)
    fs.mkdirSync(path.join(ws, 'dump'), { recursive: true });
    await cfg().update('intervalSeconds', 1, vscode.ConfigurationTarget.Workspace);
    const s = (await getApi()).sessions.list()[0];
    await s.ensureStarted();
    sessionId = s.id;
  });

  after(async () => {
    panel?.dispose();
    await cfg().update('intervalSeconds', undefined, vscode.ConfigurationTarget.Workspace);
    await cfg().update('thresholds', undefined, vscode.ConfigurationTarget.Workspace);
    await cfg().update('topTables', undefined, vscode.ConfigurationTarget.Workspace);
  });

  it('opens the monitor and samples the VSTs regularly (from the real webview)', async () => {
    panel = (await vscode.commands.executeCommand('ablDbManager.monitorDatabase', { sessionId, db: 's2k' })) as MonitorPanel;
    assert.ok(panel);
    await waitFor(() => panel.posted.find((m) => m.type === 'init'), 'init (webview ready)');
    const s = (await getApi()).sessions.get(sessionId)!;
    for (let i = 0; i < 3; i++) await s.request('query.count', { db: 's2k', table: 'OrderLine' });
    await waitFor(() => panel.history.points.length >= 3, '3 samples', 15000);
    assert.strictEqual(panel.mode, 'shared session (single-user database)');
    const last = panel.history.last!;
    assert.strictEqual(typeof last.values.commits, 'number');
    assert.strictEqual(typeof last.values.bufferHit, 'number');
    // sports2020 areas all have a variable extent: none is charted as "fillable"
    assert.deepStrictEqual(last.areas, {});
  });

  it('reuses the panel for the same database', async () => {
    const again = await vscode.commands.executeCommand('ablDbManager.monitorDatabase', { sessionId, db: 's2k' });
    assert.strictEqual(again, panel);
  });

  it('shows threshold warnings on the database in the tree', async () => {
    const api = await getApi();
    // a buffer hit ratio of at most 100 % is below a minimum of 101 %
    await cfg().update('thresholds', { bufferHitMin: 101 }, vscode.ConfigurationTarget.Workspace);
    await panel.sample();
    const s = api.sessions.get(sessionId)!;
    await waitFor(() => s.warningsOf('s2k').length > 0, 'warnings');
    const db = (await api.tree.getChildren()).find((n) => n.kind === 'db')!;
    assert.match(String(api.tree.getTreeItem(db).description), /^⚠ buffer hits /);
    assert.strictEqual((api.tree.getTreeItem(db).iconPath as vscode.ThemeIcon).id, 'warning', 'warning icon on the database');
  });

  it('exports the samples as CSV', async () => {
    const file = path.join(ws, 'dump', 'monitor.csv');
    const out = await vscode.commands.executeCommand('ablDbManager.exportMonitorCsv', { sessionId, db: 's2k', file });
    assert.strictEqual(out, file);
    const lines = fs.readFileSync(file, 'utf8').trim().split(/\r?\n/);
    assert.ok(lines.length >= 4);
    assert.match(lines[0], /^time,Commits/);
  });

  it('pauses the sampling', async () => {
    await panel.handle({ type: 'pause', paused: true });
    const n = panel.history.points.length;
    await new Promise((r) => setTimeout(r, 2500));
    assert.strictEqual(panel.history.points.length, n);
    await panel.handle({ type: 'pause', paused: false });
    await waitFor(() => panel.history.points.length > n, 'sampling resumed');
  });

  it('changes the refresh interval of the running monitor (toolbar)', async () => {
    assert.strictEqual(panel.interval, 1, 'from the setting');
    const posted = panel.posted.length;
    await panel.handle({ type: 'interval', seconds: 2 });
    assert.strictEqual(panel.interval, 2);
    assert.deepStrictEqual(panel.posted.slice(posted).find((m) => m.type === 'interval'), { type: 'interval', seconds: 2 }, 'confirmed to the webview');
    // the timer restarted with the new interval: samples are now about 2 s apart
    const n = panel.history.points.length;
    await waitFor(() => panel.history.points.length >= n + 3, '3 more samples', 15000);
    const t = panel.history.points.slice(-3).map((p) => p.t);
    assert.ok(t[2] - t[1] >= 1500 && t[1] - t[0] >= 1500, `samples ${t[1] - t[0]} ms and ${t[2] - t[1]} ms apart`);
    // a value the toolbar cannot send is ignored
    await panel.handle({ type: 'interval', seconds: 0 });
    await panel.handle({ type: 'interval', seconds: '5' as unknown as number });
    assert.strictEqual(panel.interval, 2);
    await panel.handle({ type: 'interval', seconds: 1 });
  });

  it('shows the record activity per table on the Tables page', async () => {
    const s = (await getApi()).sessions.get(sessionId)!;
    await s.request('query.count', { db: 's2k', table: 'Customer' });
    await panel.handle({ type: 'tab', tab: 'tables' });
    const sample = await waitFor(async () => {
      const p = await panel.sample();
      return p && panel.lastSample?.tables ? panel.lastSample : undefined;
    }, 'table statistics');
    const customer = sample.tables!.find((t) => t.name === 'Customer');
    assert.ok(customer && (customer.reads ?? 0) > 0, 'Customer was read');
    assert.strictEqual(sample.tableRange?.untrackedCount, 0, 'sports2020 fits in the default -tablerangesize');
  });

  it('takes the top N from the setting and from the toolbar', async () => {
    assert.strictEqual(panel.topTables, 15, 'default');
    await cfg().update('topTables', 7, vscode.ConfigurationTarget.Workspace);
    assert.strictEqual(panel.topTables, 7, 'from the setting');
    const posted = panel.posted.length;
    await panel.handle({ type: 'topTables', count: 20 });
    assert.strictEqual(panel.topTables, 20);
    assert.deepStrictEqual(panel.posted.slice(posted).find((m) => m.type === 'topTables'), { type: 'topTables', count: 20 }, 'confirmed to the webview');
    // a value the toolbar cannot send is ignored
    await panel.handle({ type: 'topTables', count: 0 });
    await panel.handle({ type: 'topTables', count: 101 });
    assert.strictEqual(panel.topTables, 20);
    await cfg().update('topTables', undefined, vscode.ConfigurationTarget.Workspace);
  });

  it('opens a table from its bar', async () => {
    const api = await getApi();
    await panel.handle({ type: 'openTable', table: 'Customer' });
    const table = await waitFor(() => api.panels.find(`${sessionId}|s2k|Customer`), 'Customer data panel');
    // a table that is not in the statistics is refused
    await panel.handle({ type: 'openTable', table: 'NoSuchTable' });
    assert.strictEqual(api.panels.find(`${sessionId}|s2k|NoSuchTable`), undefined);
    table.dispose();
  });

  it('exports the table activity as CSV from the Tables page', async () => {
    const file = path.join(ws, 'dump', 'tables.csv');
    const out = await vscode.commands.executeCommand('ablDbManager.exportMonitorCsv', { sessionId, db: 's2k', file });
    assert.strictEqual(out, file);
    const lines = fs.readFileSync(file, 'utf8').trim().split(/\r?\n/);
    assert.strictEqual(lines[0], 'table,number,reads,creates,updates,deletes');
    assert.ok(lines.some((l) => l.startsWith('Customer,')));
  });

  /** The next sample of the User activity page that matches */
  const userSample = (ok: (s: NonNullable<MonitorPanel['lastSample']>) => boolean, what: string) =>
    waitFor(async () => {
      await panel.sample();
      const s = panel.lastSample;
      return s?.userActivity && ok(s) ? s : undefined;
    }, what);

  it('shows the activity per user on the User activity page', async () => {
    const s = (await getApi()).sessions.get(sessionId)!;
    await panel.handle({ type: 'tab', tab: 'userActivity' });
    const before = await userSample(() => true, 'user statistics');
    // single-user database: the only connection is the shared session itself
    const me = before.userActivity!.find((u) => u.self);
    assert.ok(me, 'own connection');
    assert.strictEqual(me.locks, undefined, 'snapshots off by default');
    await s.request('query.count', { db: 's2k', table: 'Item' });
    const after = await userSample((x) => (x.userActivity!.find((u) => u.usr === me.usr)?.reads ?? 0) > me.reads, 'more reads');
    assert.ok(after.userActivity!.find((u) => u.usr === me.usr)!.dbAccess! > 0);
    assert.deepStrictEqual(panel.userOptions, { groupBy: 'connection', rate: false, snapshots: false });
  });

  it('drills down to the tables of a user and to the users of a table', async () => {
    const me = panel.lastSample!.userActivity!.find((u) => u.self)!;
    await panel.handle({ type: 'drill', drill: { kind: 'users', label: `${me.name} #${me.usr}`, usrs: [me.usr] } });
    const tables = await userSample((x) => x.drill === `users:${me.usr}` && !!x.userTables, 'tables of the user');
    const item = tables.userTables!.find((t) => t.name === 'Item');
    assert.ok(item && item.reads > 0, 'Item was read by the user');
    // a table of the drill-down can be opened
    const api = await getApi();
    await panel.handle({ type: 'openTable', table: 'Item' });
    (await waitFor(() => api.panels.find(`${sessionId}|s2k|Item`), 'Item data panel')).dispose();
    await panel.handle({ type: 'drill', drill: { kind: 'table', table: 'Item', num: item.num } });
    const users = await userSample((x) => x.drill === `table:${item.num}`, 'users of the table');
    assert.deepStrictEqual(users.userTables!.map((t) => t.usr), [me.usr]);
    // malformed drill-downs are ignored
    await panel.handle({ type: 'drill', drill: { kind: 'users', label: 'x', usrs: ['1); drop' as unknown as number] } });
    assert.deepStrictEqual(panel.drill, { kind: 'table', table: 'Item', num: item.num });
    await panel.handle({ type: 'drill' });
    assert.strictEqual(panel.drill, undefined);
  });

  it('adds the locks and transactions from the setting and the toolbar', async () => {
    panel.dispose();
    await cfg().update('userSnapshots', true, vscode.ConfigurationTarget.Workspace);
    try {
      panel = (await vscode.commands.executeCommand('ablDbManager.monitorDatabase', { sessionId, db: 's2k' })) as MonitorPanel;
      await waitFor(() => panel.posted.find((m) => m.type === 'init'), 'init (webview ready)');
      assert.strictEqual(panel.userOptions.snapshots, true, 'from the setting');
      await panel.handle({ type: 'tab', tab: 'userActivity' });
      const s = await userSample((x) => x.userActivity!.every((u) => typeof u.locks === 'number'), 'snapshots');
      assert.ok(s.userActivity!.length > 0);
      await panel.handle({ type: 'userOptions', options: { snapshots: false, groupBy: 'name' } });
      assert.deepStrictEqual(panel.userOptions, { groupBy: 'name', rate: false, snapshots: false });
      await userSample((x) => x.userActivity!.every((u) => u.locks === undefined), 'no snapshots');
      // a value the toolbar cannot send is ignored
      await panel.handle({ type: 'userOptions', options: { groupBy: 'table' as never } });
      assert.strictEqual(panel.userOptions.groupBy, 'name');
    } finally {
      await cfg().update('userSnapshots', undefined, vscode.ConfigurationTarget.Workspace);
    }
  });

  it('exports the user activity as CSV from the User activity page', async () => {
    const file = path.join(ws, 'dump', 'users.csv');
    const out = await vscode.commands.executeCommand('ablDbManager.exportMonitorCsv', { sessionId, db: 's2k', file });
    assert.strictEqual(out, file);
    const lines = fs.readFileSync(file, 'utf8').trim().split(/\r?\n/);
    assert.match(lines[0], /^usr,name,type,clientType,ip,device,pid,loginTime,userMisc,reads,/);
    assert.ok(lines.length >= 2);
    await panel.handle({ type: 'tab', tab: 'charts' });
  });

  it('plans PROMON on the local database', async () => {
    const r = (await vscode.commands.executeCommand('ablDbManager.openPromon', { sessionId, db: 's2k', launch: false })) as { plan: PromonPlan };
    assert.match(r.plan.dbPath.replace(/\\/g, '/'), /db\/s2k$/);
    assert.ok(r.plan.args.some((a) => /promon(\.bat)?$/.test(a)) || /promon$/.test(r.plan.executable));
  });

  it('clears the warnings when the monitor is closed', async () => {
    const s = (await getApi()).sessions.get(sessionId)!;
    panel.dispose();
    assert.deepStrictEqual(s.warningsOf('s2k'), []);
  });
});
