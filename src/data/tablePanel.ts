import { randomBytes } from 'node:crypto';
import * as vscode from 'vscode';
import type { ProjectSession } from '../backend/sessionManager';
import { FilterError, SortSpec, combineWhere, splitUserQuery } from '../query/queryBuilder';
import { columnsFromFields, toColumnFilters } from './columns';
import type { NextResult, OpenQueryResult, QueryColumn, QueryRow, RecordValues } from '../query/types';
import { InputError, parseInput } from './editLogic';
import { applyHints, ColumnHint, databaseColor, panelTitle } from './panelTitle';
import type { TableRef } from '../schema/schemaTree';
import type { FieldInfo } from '../schema/types';
import { HistoryStore, LayoutStore } from '../state/stores';
import type { Logger } from '../util/logger';
import { FromWebview, TableLayout, ToWebview, isRowAction, rowidList } from './messages';
import { escapeHtml } from '../util/html';

export const TABLE_VIEW_TYPE = 'ablDbManager.table';

export interface PanelServices {
  extensionUri: vscode.Uri;
  layouts: LayoutStore;
  history: HistoryStore;
  logger: Logger;
  /** called with the records as they are before an inline update (backups) */
  onBeforeUpdate?: (panel: TablePanel, records: { rowid: string; values: Record<string, unknown> }[]) => void;
}

export interface QueryParams {
  where: string;
  useIndex?: string;
  by?: string;
  sort: SortSpec[];
  /** what the user typed (before the column filters were added) */
  userWhere?: string;
  filters?: Record<string, string>;
}

/** One data panel (webview) showing the records of a table. */
export class TablePanel implements vscode.Disposable {
  readonly panel: vscode.WebviewPanel;
  /** Messages posted to the webview (most recent last) — used by the e2e tests */
  readonly posted: ToWebview[] = [];
  private readonly postEmitter = new vscode.EventEmitter<ToWebview>();
  readonly onDidPost = this.postEmitter.event;
  private readonly disposeEmitter = new vscode.EventEmitter<void>();
  readonly onDidDispose = this.disposeEmitter.event;

  private fields: FieldInfo[] = [];
  private columns: QueryColumn[] = [];
  private queryId?: number;
  private done = true;
  private loaded = 0;
  private last?: QueryParams;
  private chain: Promise<unknown> = Promise.resolve();
  private disposed = false;
  private ready = false;
  private pendingQuery?: { where: string; run: boolean };
  /** name of the applied view, until the layout is changed */
  private view?: string;

  constructor(
    readonly session: ProjectSession,
    readonly ref: TableRef,
    private readonly services: PanelServices,
  ) {
    const { extensionUri } = services;
    this.panel = vscode.window.createWebviewPanel(
      TABLE_VIEW_TYPE,
      panelTitle(vscode.workspace.getConfiguration('ablDbManager.panel').get<string>('titleTemplate', '<TABLE> · <DB>'), {
        table: ref.table,
        db: ref.db,
        project: session.label,
        profile: session.project?.activeProfile,
      }),
      { viewColumn: vscode.ViewColumn.Active, preserveFocus: false },
      {
        enableScripts: true,
        retainContextWhenHidden: true,
        localResourceRoots: [vscode.Uri.joinPath(extensionUri, 'dist'), vscode.Uri.joinPath(extensionUri, 'media')],
      },
    );
    this.panel.iconPath = vscode.Uri.joinPath(extensionUri, 'media', 'table.svg');
    this.panel.webview.html = this.html();
    this.panel.webview.onDidReceiveMessage((m: FromWebview) => void this.handle(m));
    this.panel.onDidDispose(() => this.dispose());
  }

  static key(ref: Pick<TableRef, 'sessionId' | 'db' | 'table'>): string {
    return `${ref.sessionId}|${ref.db}|${ref.table}`.toLowerCase();
  }

  get key(): string {
    return TablePanel.key(this.ref);
  }

  get currentColumns(): QueryColumn[] {
    return this.columns;
  }

  get currentView(): string | undefined {
    return this.view;
  }

  /** Current column set (visible fields, order, formats, widths) */
  get currentLayout(): TableLayout {
    return this.services.layouts.get(this.ref.db, this.ref.table);
  }

  /** Applies a named view; re-runs the last query when the formats change */
  async applyView(name: string | undefined, layout: TableLayout): Promise<void> {
    const formatsBefore = JSON.stringify(this.currentLayout.formats);
    await this.saveLayout(layout, false);
    this.view = name;
    this.post({ type: 'layout', layout: this.currentLayout, view: name });
    const last = this.last;
    if (last && formatsBefore !== JSON.stringify(this.currentLayout.formats)) await this.run(last.userWhere ?? '', last.filters ?? {}, last.sort);
  }

  get loadedRows(): number {
    return this.loaded;
  }

  /** Parameters of the last successful query (used by exports) */
  get lastQuery(): QueryParams | undefined {
    return this.last;
  }

  private html(): string {
    const w = this.panel.webview;
    const nonce = randomBytes(16).toString('base64');
    const script = w.asWebviewUri(vscode.Uri.joinPath(this.services.extensionUri, 'dist', 'webview.js'));
    const style = w.asWebviewUri(vscode.Uri.joinPath(this.services.extensionUri, 'media', 'table.css'));
    return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${w.cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}'; font-src ${w.cspSource};">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<link rel="stylesheet" href="${style}">
<title>${escapeHtml(this.ref.table)}</title>
</head>
<body>
<div id="app" data-view="table"></div>
<script nonce="${nonce}" src="${script}"></script>
</body>
</html>`;
  }

  post(msg: ToWebview): void {
    if (this.disposed) return;
    this.posted.push(msg);
    if (this.posted.length > 200) this.posted.shift();
    void this.panel.webview.postMessage(msg);
    this.postEmitter.fire(msg);
  }

  private get readOnly(): boolean {
    return this.session.isReadOnly(this.ref.db) || this.ref.table.startsWith('_');
  }

  private config() {
    const cfg = vscode.workspace.getConfiguration('ablDbManager.query');
    return {
      batchSize: cfg.get<number>('batchSize', 200),
      autoRun: cfg.get<boolean>('autoRun', true),
      dateFormat: cfg.get<'dmy' | 'mdy' | 'ymd'>('dateFormat', 'dmy'),
      filterDelay: cfg.get<boolean>('filterAsYouType', false) ? Math.max(100, cfg.get<number>('filterDelay', 500)) : 0,
    };
  }

  /** Serialises backend work of this panel */
  private enqueue<T>(fn: () => Promise<T>): Promise<T> {
    const p = this.chain.then(fn, fn);
    this.chain = p.catch(() => undefined);
    return p;
  }

  async handle(msg: FromWebview): Promise<void> {
    try {
      switch (msg.type) {
        case 'ready':
          await this.init();
          break;
        case 'run':
          await this.run(msg.where, msg.filters, msg.sort);
          break;
        case 'more':
          await this.more();
          break;
        case 'count':
          await this.count();
          break;
        case 'layout':
          this.view = undefined;
          await this.saveLayout(msg.layout);
          break;
        case 'copy':
          await vscode.env.clipboard.writeText(msg.text);
          break;
        case 'cancel':
          await this.closeQuery();
          this.post({ type: 'busy', busy: false });
          break;
        case 'action':
          // the action becomes a command name: only the known row actions
          if (!isRowAction(msg.action)) throw new Error(`unknown action ${String(msg.action)}`);
          await vscode.commands.executeCommand(`ablDbManager.row.${msg.action}`, {
            panelKey: this.key,
            rowids: rowidList(msg.rowids),
            column: typeof msg.column === 'string' ? msg.column : undefined,
          });
          break;
        case 'inlineEdit':
          await this.enqueue(() => this.inlineEdit(msg.rowid, msg.key, msg.value, msg.original));
          break;
      }
    } catch (e) {
      this.post({ type: 'busy', busy: false });
      this.post({ type: 'error', message: (e as Error).message, field: e instanceof FilterError ? e.field : undefined });
    }
  }

  private async init(): Promise<void> {
    const { db, table } = this.ref;
    this.fields = await this.session.schema.fields(db, table);
    const indexes = await this.session.schema.indexes(db, table);
    this.columns = columnsFromFields(this.fields);
    const cfg = this.config();
    let layout = this.services.layouts.get(db, table);
    let hintFilters: Record<string, string> | undefined;
    try {
      const hooks = await this.session.hooks();
      if (hooks.loaded) {
        const hints = await this.session.request<Record<string, ColumnHint>>('hooks.columnHints', { db, table, fields: this.fields.map((f) => f.name) });
        const saved = this.services.layouts.has?.(db, table) ?? false;
        const applied = applyHints(hints, layout, saved);
        layout = { ...layout, hidden: applied.hidden };
        if (Object.keys(applied.filters).length) hintFilters = applied.filters;
      }
    } catch (e) {
      this.services.logger.warn(`hooks: ${(e as Error).message}`);
    }
    this.ready = true;
    const pending = this.pendingQuery;
    this.pendingQuery = undefined;
    this.post({
      type: 'init',
      db,
      table,
      title: `${db}.${table}`,
      fields: this.fields,
      indexes,
      layout,
      history: this.services.history.get(db, table),
      where: pending?.where ?? '',
      readOnly: this.readOnly,
      batchSize: cfg.batchSize,
      autoRun: pending ? pending.run : cfg.autoRun,
      inlineEdit: vscode.workspace.getConfiguration('ablDbManager.edit').get<boolean>('inlineEditing', false) && !this.readOnly,
      filters: hintFilters,
      filterDelay: cfg.filterDelay,
      view: this.view,
      accent: databaseColor(vscode.workspace.getConfiguration('ablDbManager').get<Record<string, string>>('databaseColors'), db),
    });
  }

  private async closeQuery(): Promise<void> {
    const id = this.queryId;
    this.queryId = undefined;
    this.done = true;
    if (id !== undefined && this.session.state === 'ready') await this.session.request('query.close', { queryId: id }).catch(() => undefined);
  }

  /** Runs a query (also used by commands and tests); serialised with the other backend work of the panel */
  run(where: string, filters: Record<string, string> = {}, sort: SortSpec[] = []): Promise<OpenQueryResult> {
    return this.enqueue(() => this.doRun(where, filters, sort));
  }

  /** Next batch of the open query (serialised: concurrent calls never pass the row limit) */
  more(): Promise<NextResult | undefined> {
    return this.enqueue(() => this.doMore());
  }

  count(): Promise<number> {
    return this.enqueue(() => this.doCount());
  }

  private async doRun(where: string, filters: Record<string, string>, sort: SortSpec[]): Promise<OpenQueryResult> {
    const { db, table } = this.ref;
    const cfg = this.config();
    const phrases = splitUserQuery(where);
    const combined = combineWhere(phrases.where, toColumnFilters(filters, this.columns), cfg.dateFormat);
    await this.closeQuery();
    this.post({ type: 'busy', busy: true, what: 'query' });
    const layout = this.services.layouts.get(db, table);
    const params: QueryParams = { where: combined, useIndex: phrases.useIndex, by: phrases.by, sort, userWhere: where, filters: { ...filters } };
    let r: OpenQueryResult;
    try {
      r = await this.session.request<OpenQueryResult>('query.open', {
        db,
        table,
        ...params,
        formats: layout.formats,
        batchSize: cfg.batchSize,
      });
    } finally {
      this.post({ type: 'busy', busy: false });
    }
    this.last = params;
    this.columns = r.columns;
    this.queryId = r.done ? undefined : r.queryId;
    this.done = r.done;
    this.loaded = r.rows.length;
    this.post({ type: 'result', columns: r.columns, rows: r.rows, append: false, done: r.done, ms: r.ms, query: r.query });
    if (where.trim()) this.post({ type: 'history', history: await this.services.history.add(db, table, where) });
    if (Object.keys(filters).length) {
      void this.session
        .hooks()
        .then((h) => (h.loaded && h.hooks.includes('SaveFilterValue') ? this.session.request('hooks.saveFilters', { db, table, filters }) : undefined))
        .catch(() => undefined);
    }
    return r;
  }

  private async doMore(): Promise<NextResult | undefined> {
    if (this.done || this.queryId === undefined) return undefined;
    const max = vscode.workspace.getConfiguration('ablDbManager.query').get<number>('maxLoadedRows', 20000);
    if (max > 0 && this.loaded >= max) {
      this.post({ type: 'info', message: `${this.loaded} records loaded (ablDbManager.query.maxLoadedRows) — refine the query or export the data` });
      this.post({ type: 'result', columns: this.columns, rows: [], append: true, done: true, ms: 0, query: '' });
      await this.closeQuery();
      return undefined;
    }
    this.post({ type: 'busy', busy: true, what: 'more' });
    let r: NextResult;
    try {
      r = await this.session.request<NextResult>('query.next', { queryId: this.queryId, batchSize: this.config().batchSize });
    } finally {
      this.post({ type: 'busy', busy: false });
    }
    this.done = r.done;
    if (r.done) this.queryId = undefined;
    this.loaded += r.rows.length;
    this.post({ type: 'result', columns: this.columns, rows: r.rows, append: true, done: r.done, ms: r.ms, query: '' });
    return r;
  }

  private async doCount(): Promise<number> {
    const { db, table } = this.ref;
    const p = this.last ?? { where: '', sort: [] };
    this.post({ type: 'busy', busy: true, what: 'count' });
    try {
      const r = await this.session.request<{ count: number; ms: number }>('query.count', { db, table, where: p.where, useIndex: p.useIndex });
      this.post({ type: 'count', count: r.count, ms: r.ms });
      return r.count;
    } finally {
      this.post({ type: 'busy', busy: false });
    }
  }

  private async saveLayout(layout: TableLayout, notify = true): Promise<void> {
    const before = this.services.layouts.get(this.ref.db, this.ref.table);
    const empty = !layout.hidden.length && !layout.order.length && !Object.keys(layout.formats).length && !Object.keys(layout.widths).length;
    // an empty layout is a reset: forget it, so defaults (e.g. CustomShowField hooks) apply again
    if (empty) await this.services.layouts.reset(this.ref.db, this.ref.table);
    else await this.services.layouts.set(this.ref.db, this.ref.table, layout);
    if (notify && JSON.stringify(before.formats) !== JSON.stringify(layout.formats)) this.post({ type: 'info', message: 'Formats changed — re-run the query to apply them' });
  }

  get isReadOnly(): boolean {
    return this.readOnly;
  }

  /** Re-reads changed / added rows and updates the grid in place */
  async applyChanges(updated: string[], added: string[], removed: string[] = []): Promise<void> {
    const { db, table } = this.ref;
    const fetch = async (rowids: string[]): Promise<QueryRow[]> =>
      rowids.length
        ? (await this.session.request<{ rows: QueryRow[] }>('query.getRows', { db, table, rowids, formats: this.services.layouts.get(db, table).formats })).rows
        : [];
    const up = await fetch(updated);
    const add = await fetch(added);
    this.loaded += add.length - removed.length;
    this.post({ type: 'rowsChanged', updated: up, added: add, removed });
  }

  /** Saves one cell edited in the grid */
  async inlineEdit(rowid: string, key: string, text: string, original: unknown): Promise<void> {
    if (this.readOnly) throw new Error('This table is read-only');
    const col = this.columns.find((c) => c.key === key);
    if (!col) throw new Error(`unknown column ${key}`);
    const field = this.fields.find((f) => f.name === col.field);
    let value: unknown;
    try {
      value = parseInput(col.type, text, key, field?.mandatory);
    } catch (e) {
      throw e instanceof InputError ? new FilterError(e.message, col.field) : e;
    }
    const { db, table } = this.ref;
    const rec = await this.session.request<RecordValues>('query.getRecord', { db, table, rowid });
    this.services.onBeforeUpdate?.(this, [{ rowid, values: rec.values }]);
    await this.session.request('crud.save', {
      db,
      table,
      rowid,
      values: { [key]: value },
      original: { [key]: original === undefined ? null : original },
      disableTriggers: vscode.workspace.getConfiguration('ablDbManager.edit').get<boolean>('disableTriggers', false),
    });
    await this.applyChanges([rowid], []);
  }

  /** Inserts text in the query editor (fields / USE-INDEX from the tree) */
  insert(text: string): void {
    this.post({ type: 'insert', text });
  }

  /** Sets (and optionally runs) the query, also before the webview is ready */
  setQuery(where: string, run: boolean): void {
    if (!this.ready) this.pendingQuery = { where, run };
    else this.post({ type: 'setQuery', where, run });
  }

  reveal(): void {
    this.panel.reveal();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    void this.closeQuery();
    this.disposeEmitter.fire();
    this.disposeEmitter.dispose();
    this.postEmitter.dispose();
    this.panel.dispose();
  }
}

/** Keeps one panel per table (unless ablDbManager.openTableInNewPanel). */
export class TablePanelRegistry implements vscode.Disposable {
  private readonly panels = new Map<string, TablePanel[]>();
  private readonly emitter = new vscode.EventEmitter<TablePanel>();
  readonly onDidOpen = this.emitter.event;

  constructor(private readonly services: PanelServices) {}

  open(session: ProjectSession, ref: TableRef, forceNew = false): TablePanel {
    const key = TablePanel.key(ref);
    const existing = this.panels.get(key) ?? [];
    const newPanel = forceNew || vscode.workspace.getConfiguration('ablDbManager').get<boolean>('openTableInNewPanel', false);
    if (existing.length && !newPanel) {
      const p = existing[existing.length - 1];
      p.reveal();
      return p;
    }
    const p = new TablePanel(session, { sessionId: ref.sessionId, db: ref.db, table: ref.table }, this.services);
    this.panels.set(key, [...existing, p]);
    p.onDidDispose(() => {
      const list = (this.panels.get(key) ?? []).filter((x) => x !== p);
      if (list.length) this.panels.set(key, list);
      else this.panels.delete(key);
    });
    this.emitter.fire(p);
    return p;
  }

  find(key: string): TablePanel | undefined {
    const list = this.panels.get(key.toLowerCase());
    return list?.[list.length - 1];
  }

  all(): TablePanel[] {
    return [...this.panels.values()].flat();
  }

  active(): TablePanel | undefined {
    return this.all().find((p) => p.panel.active) ?? this.all().find((p) => p.panel.visible);
  }

  dispose(): void {
    for (const p of this.all()) p.dispose();
    this.panels.clear();
    this.emitter.dispose();
  }
}
