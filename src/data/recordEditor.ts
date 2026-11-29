import { randomBytes } from 'node:crypto';
import * as vscode from 'vscode';
import type { ProjectSession } from '../backend/sessionManager';
import type { RecordValues } from '../query/types';
import type { TableRef } from '../schema/schemaTree';
import type { FieldInfo } from '../schema/types';
import type { Logger } from '../util/logger';
import { writeBackup } from './backup';
import { cloneValues, originalFor } from './editLogic';
import type { EditorMode, EditorRecord, FromEditor, ToEditor } from './messages';
import { escapeHtml } from '../util/html';

export const EDITOR_VIEW_TYPE = 'ablDbManager.editor';

export interface EditorServices {
  /** shown after the title, e.g. the primary key values */
  titleSuffix?: string;
  extensionUri: vscode.Uri;
  backupFolder: () => string | undefined;
  logger: Logger;
}

export interface SaveOutcome {
  updated: string[];
  added: string[];
}

/** Record editor (webview): edit one or many records, create, clone or view. */
export class RecordEditor implements vscode.Disposable {
  readonly panel: vscode.WebviewPanel;
  readonly posted: ToEditor[] = [];
  private disposed = false;
  private readonly savedEmitter = new vscode.EventEmitter<SaveOutcome>();
  readonly onDidSave = this.savedEmitter.event;
  private readonly disposeEmitter = new vscode.EventEmitter<void>();
  readonly onDidDispose = this.disposeEmitter.event;
  lastBackup?: string;

  constructor(
    readonly session: ProjectSession,
    readonly ref: TableRef,
    readonly mode: EditorMode,
    readonly fields: FieldInfo[],
    readonly records: EditorRecord[],
    private readonly services: EditorServices,
  ) {
    const title =
      mode === 'create'
        ? `New ${ref.table}`
        : mode === 'clone'
          ? `Clone ${ref.table}`
          : `${mode === 'view' ? 'View' : 'Edit'} ${ref.table}${records.length > 1 ? ` (${records.length})` : ''}${services.titleSuffix ? ` ${services.titleSuffix}` : ''}`;
    this.panel = vscode.window.createWebviewPanel(EDITOR_VIEW_TYPE, title, { viewColumn: vscode.ViewColumn.Beside, preserveFocus: false }, {
      enableScripts: true,
      localResourceRoots: [vscode.Uri.joinPath(services.extensionUri, 'dist'), vscode.Uri.joinPath(services.extensionUri, 'media')],
    });
    this.panel.webview.html = this.html(title);
    this.panel.webview.onDidReceiveMessage((m: FromEditor) => void this.handle(m));
    this.panel.onDidDispose(() => this.dispose());
  }

  private get readOnly(): boolean {
    return this.mode === 'view' || this.session.isReadOnly(this.ref.db) || this.ref.table.startsWith('_');
  }

  private html(title: string): string {
    const w = this.panel.webview;
    const nonce = randomBytes(16).toString('base64');
    const script = w.asWebviewUri(vscode.Uri.joinPath(this.services.extensionUri, 'dist', 'webview.js'));
    const style = w.asWebviewUri(vscode.Uri.joinPath(this.services.extensionUri, 'media', 'table.css'));
    return `<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${w.cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}';">
<meta name="viewport" content="width=device-width, initial-scale=1.0"><link rel="stylesheet" href="${style}"><title>${escapeHtml(title)}</title></head>
<body><div id="app" data-view="editor"></div><script nonce="${nonce}" src="${script}"></script></body></html>`;
  }

  post(msg: ToEditor): void {
    if (this.disposed) return;
    this.posted.push(msg);
    void this.panel.webview.postMessage(msg);
  }

  async handle(msg: FromEditor): Promise<void> {
    switch (msg.type) {
      case 'ready':
        this.post({
          type: 'editorInit',
          mode: this.mode,
          db: this.ref.db,
          table: this.ref.table,
          title: this.panel.title,
          fields: this.fields,
          records: this.records,
          readOnly: this.readOnly,
          disableTriggers: vscode.workspace.getConfiguration('ablDbManager.edit').get<boolean>('disableTriggers', false),
        });
        break;
      case 'save':
        await this.save(msg.changes, msg.disableTriggers);
        break;
      case 'cancel':
        this.dispose();
        break;
      case 'copy':
        await vscode.env.clipboard.writeText(msg.text);
        break;
      case 'openLob':
        await vscode.commands.executeCommand('ablDbManager.openLob', { sessionId: this.session.id, db: this.ref.db, table: this.ref.table, rowid: this.records[0]?.rowid, field: msg.field });
        break;
    }
  }

  /** Saves the changes; returns the outcome or undefined on error (error posted to the webview) */
  async save(changes: Record<string, unknown>, disableTriggers: boolean): Promise<SaveOutcome | undefined> {
    if (this.readOnly) {
      this.post({ type: 'error', message: 'This table is read-only' });
      return undefined;
    }
    const { db, table } = this.ref;
    const outcome: SaveOutcome = { updated: [], added: [] };
    this.post({ type: 'busy', busy: true });
    try {
      if (this.mode === 'edit') {
        if (!Object.keys(changes).length) {
          this.dispose();
          return outcome;
        }
        this.backup('update');
        for (const rec of this.records) {
          const r = await this.session.request<RecordValues>('crud.save', {
            db,
            table,
            rowid: rec.rowid,
            values: changes,
            original: originalFor(rec, changes),
            disableTriggers,
          });
          outcome.updated.push(r.rowid);
        }
      } else {
        const values = this.mode === 'clone' && this.records[0] ? cloneValues(this.records[0], this.fields, changes) : changes;
        const r = await this.session.request<RecordValues>('crud.save', { db, table, values, disableTriggers });
        outcome.added.push(r.rowid);
      }
    } catch (e) {
      this.post({ type: 'busy', busy: false });
      const message = (e as Error).message;
      const field = this.fields.find((f) => message.startsWith(f.name + ':') || message.startsWith(f.name + '['))?.name;
      this.post({ type: 'error', message, field });
      // partial multi-record updates are reported too
      if (outcome.updated.length) this.savedEmitter.fire(outcome);
      return undefined;
    }
    this.post({ type: 'busy', busy: false });
    this.savedEmitter.fire(outcome);
    this.dispose();
    return outcome;
  }

  private backup(action: 'update' | 'delete'): void {
    const folder = this.services.backupFolder();
    if (!folder) return;
    try {
      this.lastBackup = writeBackup(folder, this.ref.db, this.ref.table, action, this.records);
    } catch (e) {
      this.services.logger.warn(`backup failed: ${(e as Error).message}`);
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.disposeEmitter.fire();
    this.disposeEmitter.dispose();
    this.savedEmitter.dispose();
    this.panel.dispose();
  }
}
