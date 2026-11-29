/**
 * Database log viewer: a filterable, highlightable table of a database .lg file that follows the file as it grows.
 * Ported from the OpenEdge ABL - Project Manager (same author, MIT); the webview is webview/logView.ts.
 */
import { randomBytes } from 'node:crypto';
import * as path from 'node:path';
import * as vscode from 'vscode';
import type { KeyValueStore } from '../state/stores';
import { escapeHtml } from '../util/html';
import { sanitizeHighlightRules } from './highlight';
import {
  DEFAULT_LOG_COLUMNS,
  LogEntry,
  LogFilterOptions,
  LogFilters,
  collectFilterOptions,
  logEntryFilter,
  normalizeLogColumns,
  normalizeLogViewOptions,
  regexError,
} from './logParser';
import { LogTail, formatBytes } from './logTail';
import { FromLog, LOG_PAGE_SIZE, LogDatabase, ToLog } from './messages';

export const LOG_VIEW_TYPE = 'ablDbManager.databaseLog';

const RULES_KEY = 'ablDbManager.log.highlightRules';
const COLUMNS_KEY = 'ablDbManager.log.columns';
const VIEW_KEY = 'ablDbManager.log.view';

export interface LogPanelServices {
  extensionUri: vscode.Uri;
  /** viewer preferences (highlight rules, columns, font) */
  store: KeyValueStore;
  /** the local databases whose log can be shown (database switcher) */
  databases: () => LogDatabase[];
  /** ms between two checks of the file */
  pollMs?: number;
}

function asFilters(v: unknown): LogFilters {
  const o = (typeof v === 'object' && v !== null ? v : {}) as Record<string, unknown>;
  const str = (k: string) => (typeof o[k] === 'string' ? (o[k] as string) : undefined);
  return {
    level: o.level === 'error' || o.level === 'warning' ? o.level : undefined,
    process: str('process'),
    pid: str('pid'),
    messageNumber: str('messageNumber'),
    searchText: str('searchText'),
    searchRegex: o.searchRegex === true,
  };
}

export class LogPanel implements vscode.Disposable {
  private static current?: LogPanel;
  readonly panel: vscode.WebviewPanel;
  /** messages posted to the webview (most recent last; e2e tests) */
  readonly posted: ToLog[] = [];
  private readonly postEmitter = new vscode.EventEmitter<ToLog>();
  readonly onDidPost = this.postEmitter.event;
  private tail?: LogTail;
  private entries: LogEntry[] = [];
  private filtered: LogEntry[] = [];
  private matches: (e: LogEntry) => boolean = () => true;
  /** distinct processes / PIDs, kept up to date incrementally (a 50 MB log has hundreds of thousands of lines) */
  private readonly processes = new Set<string>();
  private readonly pids = new Set<string>();
  private follow = true;
  private ready = false;
  private timer?: NodeJS.Timeout;
  private disposed = false;

  /** Opens the viewer on a log, reusing the open panel */
  static show(file: string, services: LogPanelServices): LogPanel {
    if (LogPanel.current && !LogPanel.current.disposed) {
      LogPanel.current.panel.reveal();
      LogPanel.current.select(file);
      return LogPanel.current;
    }
    LogPanel.current = new LogPanel(file, services);
    return LogPanel.current;
  }

  static get active(): LogPanel | undefined {
    return LogPanel.current && !LogPanel.current.disposed ? LogPanel.current : undefined;
  }

  private constructor(
    private file: string,
    private readonly services: LogPanelServices,
  ) {
    const { extensionUri } = services;
    this.panel = vscode.window.createWebviewPanel(LOG_VIEW_TYPE, `DB Log · ${path.basename(file)}`, vscode.ViewColumn.Active, {
      enableScripts: true,
      retainContextWhenHidden: true,
      localResourceRoots: [vscode.Uri.joinPath(extensionUri, 'dist'), vscode.Uri.joinPath(extensionUri, 'media')],
    });
    this.panel.webview.html = this.html();
    this.panel.webview.onDidReceiveMessage((m: unknown) => void this.handle(m));
    this.panel.onDidDispose(() => this.dispose());
  }

  get logFile(): string {
    return this.file;
  }

  /** Entries loaded / matching the filters (tests) */
  get counts(): { total: number; filtered: number } {
    return { total: this.entries.length, filtered: this.filtered.length };
  }

  private html(): string {
    const w = this.panel.webview;
    const nonce = randomBytes(16).toString('base64');
    const script = w.asWebviewUri(vscode.Uri.joinPath(this.services.extensionUri, 'dist', 'webview.js'));
    const style = w.asWebviewUri(vscode.Uri.joinPath(this.services.extensionUri, 'media', 'table.css'));
    return `<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${w.cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}';">
<meta name="viewport" content="width=device-width, initial-scale=1.0"><link rel="stylesheet" href="${style}"><title>${escapeHtml(path.basename(this.file))}</title></head>
<body><div id="app" data-view="log"></div><script nonce="${nonce}" src="${script}"></script></body></html>`;
  }

  post(msg: ToLog): void {
    if (this.disposed) return;
    this.posted.push(msg);
    if (this.posted.length > 200) this.posted.shift();
    void this.panel.webview.postMessage(msg);
    this.postEmitter.fire(msg);
  }

  /** Messages from the webview (untrusted: every field is checked) */
  async handle(raw: unknown): Promise<void> {
    if (typeof raw !== 'object' || raw === null) return;
    const msg = raw as FromLog & Record<string, unknown>;
    try {
      switch (msg.type) {
        case 'ready':
          this.ready = true;
          this.post({
            type: 'init',
            columns: normalizeLogColumns(this.services.store.get(COLUMNS_KEY)),
            view: normalizeLogViewOptions(this.services.store.get(VIEW_KEY)),
            rules: sanitizeHighlightRules(this.services.store.get(RULES_KEY, [])),
            follow: this.follow,
          });
          this.select(this.file);
          break;
        case 'select':
          if (typeof msg.file === 'string' && this.services.databases().some((d) => d.file === msg.file)) this.select(msg.file);
          break;
        case 'refresh':
          this.load();
          break;
        case 'filter':
          this.applyFilters(asFilters(msg.filters));
          break;
        case 'follow':
          this.follow = msg.follow === true;
          break;
        case 'page':
          this.postPage(typeof msg.start === 'number' && Number.isFinite(msg.start) ? msg.start : 0, false);
          break;
        case 'openInEditor':
          await this.openInEditor(typeof msg.line === 'number' ? msg.line : undefined);
          break;
        case 'saveRules': {
          const rules = sanitizeHighlightRules(msg.rules);
          await this.services.store.update(RULES_KEY, rules);
          this.post({ type: 'rules', rules });
          break;
        }
        case 'saveColumns':
          await this.services.store.update(COLUMNS_KEY, normalizeLogColumns(msg.columns));
          break;
        case 'resetColumns':
          await this.services.store.update(COLUMNS_KEY, undefined);
          this.post({ type: 'columns', columns: DEFAULT_LOG_COLUMNS.map((c) => ({ ...c })) });
          break;
        case 'saveView':
          await this.services.store.update(VIEW_KEY, normalizeLogViewOptions(msg.view));
          break;
      }
    } catch (e) {
      this.post({ type: 'error', message: (e as Error).message });
    }
  }

  /** Shows another log (the panel stays) */
  select(file: string): void {
    this.file = file;
    this.panel.title = `DB Log · ${path.basename(file)}`;
    if (!this.ready) return;
    const list = this.services.databases();
    if (!list.some((d) => d.file === file)) list.unshift({ file, label: path.basename(file, '.lg') });
    this.post({ type: 'databases', list, selected: file });
    this.load();
  }

  /** (Re)loads the whole file and follows it */
  load(): void {
    this.stopPolling();
    this.tail = new LogTail(this.file);
    this.entries = [];
    this.filtered = [];
    this.processes.clear();
    this.pids.clear();
    this.post({ type: 'reset' });
    this.post({ type: 'loading' });
    if (!this.tail.exists()) {
      this.post({ type: 'file', text: this.file, title: this.file });
      this.post({ type: 'error', message: `Logfile not found: ${this.file}. Waiting for it to be created…` });
      this.postPage(0, false);
    } else {
      this.post({ type: 'error', message: '' });
      try {
        this.add(this.tail.load(), true);
      } catch (e) {
        this.post({ type: 'error', message: `Cannot read ${this.file}: ${(e as Error).message}` });
      }
    }
    this.timer = setInterval(() => this.poll(), this.services.pollMs ?? 1000);
  }

  /** Reads what was appended since the last check (also used by the tests) */
  poll(): void {
    if (!this.tail || this.disposed) return;
    let r: LogEntry[] | 'reload';
    try {
      r = this.tail.poll();
    } catch (e) {
      this.post({ type: 'error', message: `Cannot read ${this.file}: ${(e as Error).message}` });
      return;
    }
    if (r === 'reload') this.load();
    else if (r.length) this.add(r, false);
  }

  private add(newEntries: LogEntry[], initial: boolean): void {
    this.entries.push(...newEntries);
    const newFiltered = newEntries.filter(this.matches);
    this.filtered.push(...newFiltered);
    const before = this.processes.size + this.pids.size;
    const added: LogFilterOptions = collectFilterOptions(newEntries);
    for (const p of added.processes) this.processes.add(p);
    for (const p of added.pids) this.pids.add(p);
    if (this.processes.size + this.pids.size !== before || initial) {
      this.post({ type: 'filterOptions', processes: [...this.processes].sort(), pids: [...this.pids].sort((a, b) => Number(a) - Number(b)) });
    }
    if (this.tail) {
      const skipped = this.tail.skippedBytes > 0 ? ` · first ${formatBytes(this.tail.skippedBytes)} not loaded` : '';
      this.post({ type: 'file', text: `${path.basename(this.file)} · ${formatBytes(this.tail.offset)}${skipped}`, title: this.file });
    }
    if (initial) this.postPage(this.follow ? this.lastPageStart() : 0, this.follow);
    else this.post({ type: 'appended', total: this.entries.length, filtered: this.filtered.length, added: newFiltered.length });
  }

  private applyFilters(filters: LogFilters): void {
    if (filters.searchRegex && filters.searchText) {
      const error = regexError(filters.searchText);
      if (error) {
        this.post({ type: 'regexError', message: error });
        return;
      }
    }
    this.post({ type: 'regexError', message: '' });
    this.matches = logEntryFilter(filters);
    this.filtered = this.entries.filter(this.matches);
    this.postPage(this.follow ? this.lastPageStart() : 0, this.follow);
  }

  private lastPageStart(): number {
    return Math.max(0, this.filtered.length - LOG_PAGE_SIZE);
  }

  private postPage(start: number, scrollToEnd: boolean): void {
    const s = Math.max(0, Math.min(Math.floor(start), this.lastPageStart()));
    this.post({ type: 'page', entries: this.filtered.slice(s, s + LOG_PAGE_SIZE), start: s, total: this.entries.length, filtered: this.filtered.length, scrollToEnd });
  }

  async openInEditor(line?: number): Promise<vscode.TextEditor | undefined> {
    if (!this.tail?.exists()) return undefined;
    const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(this.file));
    const editor = await vscode.window.showTextDocument(doc, { preview: false, viewColumn: vscode.ViewColumn.Beside });
    const target = Math.min(Math.max((line ?? doc.lineCount) - 1, 0), doc.lineCount - 1);
    const pos = new vscode.Position(target, 0);
    editor.selection = new vscode.Selection(pos, pos);
    editor.revealRange(new vscode.Range(pos, pos), vscode.TextEditorRevealType.InCenter);
    return editor;
  }

  private stopPolling(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.stopPolling();
    if (LogPanel.current === this) LogPanel.current = undefined;
    this.postEmitter.dispose();
    this.panel.dispose();
  }
}
