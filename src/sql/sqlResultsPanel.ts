/**
 * Results of the SQL statements run against one database: one tab per statement (rows or rows affected) and a
 * Messages tab. Fetch more, copy, export, commit / rollback, cancel.
 */
import { randomBytes } from 'node:crypto';
import * as fs from 'node:fs';
import * as vscode from 'vscode';
import { escapeHtml } from '../util/html';
import type { Logger } from '../util/logger';
import type { FromSql, SqlConnectionState, SqlStatementOutcome, ToSql } from './messages';
import { SqlConnection, SqlConnectionManager, sqlConfig } from './sqlConnections';
import { resultToCsv, resultToJson, resultToTsv, resultToXlsx } from './sqlExport';

export const SQL_RESULTS_VIEW_TYPE = 'ablDbManager.sqlResults';

export function connectionState(c: SqlConnection): SqlConnectionState {
  return { db: c.db, user: c.info.user, url: c.target.url, readOnly: c.readOnly, autoCommit: c.autoCommit, inTransaction: c.inTransaction };
}

export class SqlResultsPanel implements vscode.Disposable {
  readonly panel: vscode.WebviewPanel;
  /** outcomes of the latest batch (also used by the tests) */
  outcomes: SqlStatementOutcome[] = [];
  readonly posted: ToSql[] = [];
  batch = 0;
  private ready = false;
  private readonly queue: ToSql[] = [];
  private disposed = false;
  private readonly disposeEmitter = new vscode.EventEmitter<void>();
  readonly onDidDispose = this.disposeEmitter.event;
  private readonly subscriptions: vscode.Disposable[] = [];

  constructor(
    readonly connection: SqlConnection,
    manager: SqlConnectionManager,
    private readonly extensionUri: vscode.Uri,
    private readonly logger: Logger,
  ) {
    this.panel = vscode.window.createWebviewPanel(SQL_RESULTS_VIEW_TYPE, `SQL · ${connection.db}`, { viewColumn: vscode.ViewColumn.Beside, preserveFocus: true }, {
      enableScripts: true,
      retainContextWhenHidden: true,
      localResourceRoots: [vscode.Uri.joinPath(extensionUri, 'dist'), vscode.Uri.joinPath(extensionUri, 'media')],
    });
    this.panel.iconPath = vscode.Uri.joinPath(extensionUri, 'media', 'table.svg');
    this.panel.webview.html = this.html();
    this.subscriptions.push(
      this.panel.webview.onDidReceiveMessage((m: FromSql) => void this.handle(m)),
      manager.onDidChange((c) => {
        if (c === this.connection) this.post({ type: 'connection', connection: connectionState(c) });
      }),
    );
    this.panel.onDidDispose(() => this.dispose());
  }

  private html(): string {
    const w = this.panel.webview;
    const nonce = randomBytes(16).toString('base64');
    const script = w.asWebviewUri(vscode.Uri.joinPath(this.extensionUri, 'dist', 'webview.js'));
    const style = w.asWebviewUri(vscode.Uri.joinPath(this.extensionUri, 'media', 'table.css'));
    return `<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${w.cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}';">
<meta name="viewport" content="width=device-width, initial-scale=1.0"><link rel="stylesheet" href="${style}"><title>SQL ${escapeHtml(this.connection.db)}</title></head>
<body><div id="app" data-view="sql"></div><script nonce="${nonce}" src="${script}"></script></body></html>`;
  }

  post(msg: ToSql): void {
    if (this.disposed) return;
    this.posted.push(msg);
    if (this.posted.length > 100) this.posted.shift();
    if (!this.ready) this.queue.push(msg);
    else void this.panel.webview.postMessage(msg);
  }

  reveal(): void {
    this.panel.reveal(undefined, true);
  }

  /** A new run: the earlier results are replaced */
  startBatch(count: number): number {
    this.batch++;
    this.outcomes = [];
    this.post({ type: 'batch', batch: this.batch, count, connection: connectionState(this.connection) });
    return this.batch;
  }

  addOutcome(batch: number, outcome: SqlStatementOutcome): void {
    if (batch !== this.batch) return;
    this.outcomes.push(outcome);
    this.post({ type: 'outcome', batch, outcome });
  }

  endBatch(batch: number, cancelled: boolean): void {
    this.post({ type: 'done', batch, cancelled });
  }

  async handle(msg: FromSql): Promise<void> {
    try {
      await this.dispatch(msg);
    } catch (e) {
      this.logger.error(e as Error);
      this.post({ type: 'error', message: (e as Error).message });
    }
  }

  private async dispatch(msg: FromSql): Promise<void> {
    const c = this.connection;
    switch (msg.type) {
      case 'ready':
        this.ready = true;
        void this.panel.webview.postMessage({ type: 'init', title: `${c.db} — ${c.session.label}` } satisfies ToSql);
        for (const m of this.queue.splice(0)) void this.panel.webview.postMessage(m);
        break;
      case 'fetchMore':
        await this.fetchMore(msg.index);
        break;
      case 'cancel':
        await c.engine.cancel();
        break;
      case 'commit':
        await vscode.commands.executeCommand('ablDbManager.sql.commit', { sessionId: c.session.id, db: c.db });
        break;
      case 'rollback':
        await vscode.commands.executeCommand('ablDbManager.sql.rollback', { sessionId: c.session.id, db: c.db });
        break;
      case 'autoCommit':
        await vscode.commands.executeCommand('ablDbManager.sql.setAutoCommit', { sessionId: c.session.id, db: c.db, value: msg.value === true });
        break;
      case 'copy': {
        const r = this.rowsOf(msg.index);
        if (r) await vscode.env.clipboard.writeText(resultToTsv(r.columns, r.rows));
        break;
      }
      case 'export':
        await this.exportResult(msg.index, msg.format);
        break;
    }
  }

  private rowsOf(index: number) {
    const r = this.outcomes.find((o) => o.index === index)?.result;
    return r?.kind === 'rows' ? r : undefined;
  }

  /** The next rows of a result (also used by the tests) */
  async fetchMore(index: number): Promise<number> {
    const r = this.rowsOf(index);
    if (!r?.more || r.cursor === undefined) return 0;
    const batch = this.batch;
    const page = await this.connection.engine.fetch(r.cursor, sqlConfig().maxRows);
    if (batch !== this.batch) return 0;
    r.rows.push(...page.rows);
    r.more = page.more;
    this.post({ type: 'rows', batch, index, rows: page.rows, more: page.more });
    return page.rows.length;
  }

  /** Writes a result to a file (also used by the tests, with a file) */
  async exportResult(index: number, format: 'csv' | 'json' | 'xlsx', file?: string): Promise<string | undefined> {
    const r = this.rowsOf(index);
    if (!r) throw new Error('This result has no rows to export');
    let target = file;
    if (!target) {
      const root = this.connection.session.project?.rootDir ?? '.';
      const uri = await vscode.window.showSaveDialog({ defaultUri: vscode.Uri.file(`${root}/${this.connection.db}-sql-${index + 1}.${format}`), filters: { [format.toUpperCase()]: [format] } });
      if (!uri) return undefined;
      target = uri.fsPath;
    }
    if (r.more) {
      const go = file
        ? 'Only the rows read so far'
        : await vscode.window.showWarningMessage(`Only the ${r.rows.length} rows read so far are exported. Fetch the others first with "Fetch more".`, { modal: true }, 'Only the rows read so far');
      if (!go) return undefined;
    }
    if (format === 'xlsx') fs.writeFileSync(target, resultToXlsx(this.connection.db, r.columns, r.rows));
    else fs.writeFileSync(target, format === 'csv' ? resultToCsv(r.columns, r.rows) : resultToJson(r.columns, r.rows), 'utf8');
    this.logger.info(`exported ${r.rows.length} SQL row(s) of ${this.connection.db} to ${target}`);
    return target;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const s of this.subscriptions) s.dispose();
    this.disposeEmitter.fire();
    this.disposeEmitter.dispose();
    this.panel.dispose();
  }
}
