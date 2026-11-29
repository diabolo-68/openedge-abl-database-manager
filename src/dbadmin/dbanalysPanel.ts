/** Database analysis report (proutil -C dbanalys): a sortable table and the raw report. Webview: webview/dbanalysView.ts */
import { randomBytes } from 'node:crypto';
import * as vscode from 'vscode';
import { escapeHtml } from '../util/html';
import type { DbanalysRow } from './dbanalys';

export const DBANALYS_VIEW_TYPE = 'ablDbManager.dbanalys';

export type ToDbanalys = { type: 'report'; db: string; dbPath: string; rows: DbanalysRow[]; raw: string; time: string };
export type FromDbanalys = { type: 'ready' } | { type: 'rerun' };

export class DbanalysPanel implements vscode.Disposable {
  readonly panel: vscode.WebviewPanel;
  readonly posted: ToDbanalys[] = [];
  private disposed = false;
  private readonly disposeEmitter = new vscode.EventEmitter<void>();
  readonly onDidDispose = this.disposeEmitter.event;

  constructor(
    private report: ToDbanalys,
    extensionUri: vscode.Uri,
    private readonly rerun: () => void,
  ) {
    this.panel = vscode.window.createWebviewPanel(DBANALYS_VIEW_TYPE, `dbanalys · ${report.db}`, vscode.ViewColumn.Active, {
      enableScripts: true,
      localResourceRoots: [vscode.Uri.joinPath(extensionUri, 'dist'), vscode.Uri.joinPath(extensionUri, 'media')],
    });
    const w = this.panel.webview;
    const nonce = randomBytes(16).toString('base64');
    const script = w.asWebviewUri(vscode.Uri.joinPath(extensionUri, 'dist', 'webview.js'));
    const style = w.asWebviewUri(vscode.Uri.joinPath(extensionUri, 'media', 'table.css'));
    w.html = `<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${w.cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}';">
<meta name="viewport" content="width=device-width, initial-scale=1.0"><link rel="stylesheet" href="${style}"><title>dbanalys ${escapeHtml(report.db)}</title></head>
<body><div id="app" data-view="dbanalys"></div><script nonce="${nonce}" src="${script}"></script></body></html>`;
    w.onDidReceiveMessage((m: unknown) => {
      const type = (m as { type?: unknown } | null)?.type;
      if (type === 'ready') this.post(this.report);
      else if (type === 'rerun') this.rerun();
    });
    this.panel.onDidDispose(() => this.dispose());
  }

  /** Shows a new report in the open panel */
  update(report: ToDbanalys): void {
    this.report = report;
    this.post(report);
    this.panel.reveal();
  }

  private post(msg: ToDbanalys): void {
    if (this.disposed) return;
    this.posted.push(msg);
    if (this.posted.length > 5) this.posted.shift();
    void this.panel.webview.postMessage(msg);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.disposeEmitter.fire();
    this.disposeEmitter.dispose();
    this.panel.dispose();
  }
}
