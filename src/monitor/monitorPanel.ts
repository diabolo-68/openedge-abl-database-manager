import { randomBytes } from 'node:crypto';
import * as fs from 'node:fs';
import * as vscode from 'vscode';
import type { AblBackend } from '../backend/backendClient';
import type { ProjectSession } from '../backend/sessionManager';
import { isSingleUser } from '../tools/toolLauncher';
import type { Logger } from '../util/logger';
import { FromMonitor, MonitorTab, ToMonitor, isMonitorTab, MAX_REFRESH_SECONDS, refreshSeconds } from './messages';
import { DEFAULT_THRESHOLDS, MetricHistory, MetricPoint, Thresholds, pointsToCsv, toPoint, warnings } from './metrics';
import { DEFAULT_TOP_TABLES, parseTopTables, tablesToCsv } from './tableActivity';
import { DEFAULT_USER_OPTIONS, Drill, UserOptions, drillKey, drillParams, parseDrill, parseUserOptions, usersToCsv } from './userActivity';
import type { MonitorSample } from './types';
import { escapeHtml } from '../util/html';

export const MONITOR_VIEW_TYPE = 'ablDbManager.monitor';

const TAB_SECTIONS: Record<MonitorTab, string> = {
  charts: 'transactions,areas',
  tables: 'tables,transactions,areas',
  userActivity: 'userActivity,transactions,areas',
  users: 'users,transactions,areas',
  locks: 'locks,transactions,areas',
  transactions: 'transactions,areas',
  areas: 'transactions,areas',
  params: 'params,transactions,areas',
};

interface Requester {
  request<T>(method: string, params?: Record<string, unknown>): Promise<T>;
}

/** Database monitor panel: samples the VSTs every n seconds, keeps a history and shows charts. */
export class MonitorPanel implements vscode.Disposable {
  readonly panel: vscode.WebviewPanel;
  readonly history: MetricHistory;
  readonly posted: ToMonitor[] = [];
  private timer?: NodeJS.Timeout;
  private side?: AblBackend;
  private prev?: MonitorSample;
  private tab: MonitorTab = 'charts';
  private sampling = false;
  /** a sample was asked for while one was running: take another one when it ends */
  private again = false;
  private disposed = false;
  /** chosen in the toolbar; the setting otherwise */
  private chosenInterval?: number;
  /** top N of the table charts chosen in the toolbar; the setting otherwise */
  private chosenTop?: number;
  /** options of the User activity page (toolbar); the snapshots default to the setting */
  userOptions: UserOptions;
  /** drill-down of the User activity page */
  drill?: Drill;
  paused = false;
  /** "dedicated session" or "shared session (single-user)" */
  mode = '';
  private readonly disposeEmitter = new vscode.EventEmitter<void>();
  readonly onDidDispose = this.disposeEmitter.event;
  private readonly sampleEmitter = new vscode.EventEmitter<MetricPoint>();
  readonly onDidSample = this.sampleEmitter.event;

  constructor(
    readonly session: ProjectSession,
    readonly db: string,
    private readonly extensionUri: vscode.Uri,
    private readonly logger: Logger,
    private readonly onWarnings: (db: string, warnings: string[]) => void,
  ) {
    const cfg = vscode.workspace.getConfiguration('ablDbManager.monitor');
    this.history = new MetricHistory(cfg.get<number>('historyMinutes', 60));
    this.userOptions = { ...DEFAULT_USER_OPTIONS, snapshots: cfg.get<boolean>('userSnapshots', false) === true };
    this.panel = vscode.window.createWebviewPanel(MONITOR_VIEW_TYPE, `Monitor · ${db}`, vscode.ViewColumn.Active, {
      enableScripts: true,
      retainContextWhenHidden: true,
      localResourceRoots: [vscode.Uri.joinPath(extensionUri, 'dist'), vscode.Uri.joinPath(extensionUri, 'media')],
    });
    this.panel.iconPath = vscode.Uri.joinPath(extensionUri, 'media', 'table.svg');
    this.panel.webview.html = this.html();
    this.panel.webview.onDidReceiveMessage((m: FromMonitor) => void this.handle(m));
    this.panel.onDidDispose(() => this.dispose());
  }

  static key(sessionId: string, db: string): string {
    return `${sessionId}|${db}`.toLowerCase();
  }

  /** Seconds between two samples */
  get interval(): number {
    if (this.chosenInterval) return this.chosenInterval;
    const setting = vscode.workspace.getConfiguration('ablDbManager.monitor').get<number>('intervalSeconds', 5);
    // clamped to 1 s – 1 h; a value that is not a number falls back to the default
    return refreshSeconds(Math.min(MAX_REFRESH_SECONDS, Math.max(1, Math.round(Number(setting))))) ?? 5;
  }

  /** Change the refresh interval of this monitor (toolbar); the timer restarts with it */
  setIntervalSeconds(seconds: unknown): void {
    const s = refreshSeconds(seconds);
    if (s === undefined) return;
    this.chosenInterval = s;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = setInterval(() => void this.sample(), s * 1000);
    }
    this.post({ type: 'interval', seconds: s });
  }

  /** Number of tables in each table activity chart */
  get topTables(): number {
    if (this.chosenTop) return this.chosenTop;
    const setting = vscode.workspace.getConfiguration('ablDbManager.monitor').get<number>('topTables', DEFAULT_TOP_TABLES);
    return parseTopTables(Math.round(Number(setting))) ?? DEFAULT_TOP_TABLES;
  }

  /** Change the top N of this monitor (toolbar) */
  setTopTables(count: unknown): void {
    const n = parseTopTables(count);
    if (n === undefined) return;
    this.chosenTop = n;
    this.post({ type: 'topTables', count: n });
  }

  private get thresholds(): Thresholds {
    return { ...DEFAULT_THRESHOLDS, ...vscode.workspace.getConfiguration('ablDbManager.monitor').get<Thresholds>('thresholds', {}) };
  }

  private html(): string {
    const w = this.panel.webview;
    const nonce = randomBytes(16).toString('base64');
    const script = w.asWebviewUri(vscode.Uri.joinPath(this.extensionUri, 'dist', 'webview.js'));
    const style = w.asWebviewUri(vscode.Uri.joinPath(this.extensionUri, 'media', 'table.css'));
    return `<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${w.cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}';">
<meta name="viewport" content="width=device-width, initial-scale=1.0"><link rel="stylesheet" href="${style}"><title>Monitor ${escapeHtml(this.db)}</title></head>
<body><div id="app" data-view="monitor"></div><script nonce="${nonce}" src="${script}"></script></body></html>`;
  }

  post(msg: ToMonitor): void {
    if (this.disposed) return;
    this.posted.push(msg);
    if (this.posted.length > 50) this.posted.shift();
    void this.panel.webview.postMessage(msg);
  }

  /** The requester used for sampling: a dedicated session, or the project session for single-user databases */
  private async requester(): Promise<Requester> {
    if (this.side?.state === 'ready') return this.side;
    const conn = this.session.database(this.db);
    if (!conn) throw new Error(`unknown database ${this.db}`);
    if (isSingleUser(conn.connect)) {
      this.mode = 'shared session (single-user database)';
      return this.session;
    }
    const side = await this.session.createSideBackend(this.db, 'monitor');
    if (this.disposed) {
      // closed while the session started: dispose() had nothing to stop yet
      await side.stop();
      throw new Error('monitor closed');
    }
    this.side = side;
    this.mode = 'dedicated session';
    return side;
  }

  async handle(msg: FromMonitor): Promise<void> {
    try {
      await this.dispatch(msg);
    } catch (e) {
      // e.g. the CSV file cannot be written: the webview button has no other way to report it
      this.logger.error(e as Error);
      void vscode.window.showErrorMessage(`ABL Database Manager: ${(e as Error).message}`);
    }
  }

  private async dispatch(msg: FromMonitor): Promise<void> {
    switch (msg.type) {
      case 'ready':
        this.post({
          type: 'init',
          title: `${this.db} — ${this.session.label}`,
          db: this.db,
          intervalSeconds: this.interval,
          historyMinutes: this.history.maxMinutes,
          thresholds: this.thresholds,
          points: this.history.points,
          paused: this.paused,
          topTables: this.topTables,
          userOptions: this.userOptions,
        });
        this.start();
        break;
      case 'pause':
        this.setPaused(msg.paused === true);
        break;
      case 'interval':
        this.setIntervalSeconds(msg.seconds);
        break;
      case 'tab':
        if (!isMonitorTab(msg.tab)) return;
        this.tab = msg.tab;
        void this.sample();
        break;
      case 'topTables':
        this.setTopTables(msg.count);
        break;
      case 'openTable':
        if (typeof msg.table !== 'string' || ![...(this.prev?.tables ?? []), ...(this.prev?.userTables ?? [])].some((t) => t.name === msg.table)) return;
        await vscode.commands.executeCommand('ablDbManager.openTable', { sessionId: this.session.id, db: this.db, table: msg.table });
        break;
      case 'userOptions': {
        const o = parseUserOptions(msg.options, this.userOptions);
        if (!o) return;
        const resample = o.snapshots !== this.userOptions.snapshots;
        this.userOptions = o;
        this.post({ type: 'userOptions', options: o });
        if (resample && this.tab === 'userActivity') void this.sample();
        break;
      }
      case 'drill':
        // undefined: back to all users; anything malformed is ignored
        if (msg.drill !== undefined && !parseDrill(msg.drill)) return;
        this.drill = parseDrill(msg.drill);
        if (this.tab === 'userActivity') void this.sample();
        break;
      case 'export':
        await this.exportCsv();
        break;
    }
  }

  start(): void {
    if (this.timer || this.paused || this.disposed) return;
    void this.sample();
    this.timer = setInterval(() => void this.sample(), this.interval * 1000);
  }

  setPaused(paused: boolean): void {
    this.paused = paused;
    if (paused && this.timer) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
    this.post({ type: 'paused', paused });
    if (!paused) this.start();
  }

  /** One sample (also used by the tests) */
  async sample(): Promise<MetricPoint | undefined> {
    if (this.disposed) return undefined;
    if (this.sampling) {
      this.again = true;
      return undefined;
    }
    this.sampling = true;
    try {
      const r = await this.requester();
      const users = this.tab === 'userActivity';
      const params = users ? { ...drillParams(this.drill), snapshots: this.userOptions.snapshots } : {};
      const s = await r.request<MonitorSample>('monitor.sample', { db: this.db, sections: TAB_SECTIONS[this.tab], ...params });
      if (users) s.drill = drillKey(this.drill);
      const point = toPoint(this.prev, s);
      this.prev = s;
      this.history.add(point);
      const w = warnings(point, this.thresholds);
      this.onWarnings(this.db, w);
      this.post({ type: 'sample', point, sample: s, warnings: w });
      this.sampleEmitter.fire(point);
      return point;
    } catch (e) {
      this.logger.warn(`monitor ${this.db}: ${(e as Error).message}`);
      this.post({ type: 'error', message: (e as Error).message });
      return undefined;
    } finally {
      this.sampling = false;
      if (this.again && !this.disposed) {
        // the tab or the drill-down changed during the sample
        this.again = false;
        void this.sample();
      }
    }
  }

  /** The latest sample (also used by the tests) */
  get lastSample(): MonitorSample | undefined {
    return this.prev;
  }

  /** CSV of the samples, or of the table / user activity when that page is shown */
  async exportCsv(file?: string, what: 'samples' | 'tables' | 'users' = this.tab === 'tables' ? 'tables' : this.tab === 'userActivity' ? 'users' : 'samples'): Promise<string | undefined> {
    let target = file;
    if (!target) {
      const uri = await vscode.window.showSaveDialog({
        defaultUri: vscode.Uri.file(`${this.session.project?.rootDir ?? '.'}/${this.db}-${what === 'samples' ? 'monitor' : what}.csv`),
        filters: { CSV: ['csv'] },
      });
      if (!uri) return undefined;
      target = uri.fsPath;
    }
    const csv = what === 'tables' ? tablesToCsv(this.prev?.tables) : what === 'users' ? usersToCsv(this.prev?.userActivity) : pointsToCsv(this.history.points);
    fs.writeFileSync(target, csv, 'utf8');
    return target;
  }

  reveal(): void {
    this.panel.reveal();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (this.timer) clearInterval(this.timer);
    this.onWarnings(this.db, []);
    void this.side?.stop();
    this.disposeEmitter.fire();
    this.disposeEmitter.dispose();
    this.sampleEmitter.dispose();
    this.panel.dispose();
  }
}
