/**
 * The SQL Queries view: workspace queries (.sql files in a folder of the workspace, shared through git), my queries
 * (in the extension's global storage, in every workspace) and the history of the statements run.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { oneLine, shortTime } from './queryFiles';
import type { SqlHistory, SqlHistoryEntry } from './sqlHistory';

export type QueryRootKind = 'workspace' | 'personal';

export type QueryNode =
  | { kind: 'root'; root: QueryRootKind; dir: string }
  | { kind: 'folder'; root: QueryRootKind; dir: string }
  | { kind: 'file'; root: QueryRootKind; file: string }
  | { kind: 'historyRoot' }
  | { kind: 'history'; index: number; entry: SqlHistoryEntry }
  | { kind: 'message'; text: string };

export const QUERIES_MIME = 'application/vnd.code.tree.ablDbManager.sqlQueries';

export class SqlQueriesTree implements vscode.TreeDataProvider<QueryNode>, vscode.TreeDragAndDropController<QueryNode>, vscode.Disposable {
  private readonly emitter = new vscode.EventEmitter<QueryNode | undefined>();
  readonly onDidChangeTreeData = this.emitter.event;
  readonly dragMimeTypes = [QUERIES_MIME];
  readonly dropMimeTypes = [QUERIES_MIME];
  private watcher?: vscode.FileSystemWatcher;
  private readonly subscriptions: vscode.Disposable[] = [];

  constructor(
    private readonly history: SqlHistory,
    private readonly personalDir: string,
  ) {
    this.watch();
    this.subscriptions.push(
      vscode.workspace.onDidChangeConfiguration((e) => {
        if (e.affectsConfiguration('ablDbManager.sql.queriesFolder')) {
          this.watch();
          this.refresh();
        }
      }),
      vscode.workspace.onDidChangeWorkspaceFolders(() => {
        this.watch();
        this.refresh();
      }),
    );
  }

  /** Folder of the workspace queries (setting, relative to the first workspace folder), undefined without a folder */
  get workspaceDir(): string | undefined {
    const root = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
    if (!root) return undefined;
    const setting = vscode.workspace.getConfiguration('ablDbManager.sql').get<string>('queriesFolder', '.vscode/sql') || '.vscode/sql';
    return path.resolve(root, setting);
  }

  dirOf(root: QueryRootKind): string | undefined {
    return root === 'workspace' ? this.workspaceDir : this.personalDir;
  }

  private watch(): void {
    this.watcher?.dispose();
    const dir = this.workspaceDir;
    if (!dir) return;
    this.watcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(vscode.Uri.file(dir), '**/*'));
    const r = () => this.refresh();
    this.watcher.onDidCreate(r);
    this.watcher.onDidDelete(r);
  }

  refresh(): void {
    this.emitter.fire(undefined);
  }

  getTreeItem(n: QueryNode): vscode.TreeItem {
    switch (n.kind) {
      case 'root': {
        const item = new vscode.TreeItem(n.root === 'workspace' ? 'Workspace queries' : 'My queries', vscode.TreeItemCollapsibleState.Expanded);
        item.description = n.root === 'workspace' ? vscode.workspace.asRelativePath(n.dir) : 'all workspaces';
        item.tooltip = n.dir;
        // screen readers: the name, not the folder path of the tooltip
        item.accessibilityInformation = { label: `${item.label} (${item.description})` };
        item.iconPath = new vscode.ThemeIcon(n.root === 'workspace' ? 'repo' : 'account');
        item.contextValue = `sqlRoot.${n.root}`;
        return item;
      }
      case 'folder': {
        const item = new vscode.TreeItem(path.basename(n.dir), vscode.TreeItemCollapsibleState.Collapsed);
        item.resourceUri = vscode.Uri.file(n.dir);
        item.iconPath = vscode.ThemeIcon.Folder;
        item.contextValue = 'sqlFolder';
        return item;
      }
      case 'file': {
        const item = new vscode.TreeItem(path.basename(n.file).replace(/\.sql$/i, ''), vscode.TreeItemCollapsibleState.None);
        item.resourceUri = vscode.Uri.file(n.file);
        item.iconPath = new vscode.ThemeIcon('file-code');
        item.tooltip = n.file;
        item.accessibilityInformation = { label: `${item.label} (SQL query)` };
        item.command = { command: 'vscode.open', title: 'Open', arguments: [vscode.Uri.file(n.file)] };
        item.contextValue = 'sqlQuery';
        return item;
      }
      case 'historyRoot': {
        const n2 = this.history.entries().length;
        const item = new vscode.TreeItem('History', vscode.TreeItemCollapsibleState.Collapsed);
        item.description = `${n2} statement${n2 === 1 ? '' : 's'}`;
        item.iconPath = new vscode.ThemeIcon('history');
        item.contextValue = 'sqlHistoryRoot';
        return item;
      }
      case 'history': {
        const e = n.entry;
        const item = new vscode.TreeItem(oneLine(e.sql, 70), vscode.TreeItemCollapsibleState.None);
        item.description = `${e.db} · ${shortTime(e.time)}`;
        const md = new vscode.MarkdownString();
        md.appendMarkdown(`**${e.db}** (${e.project}) · ${shortTime(e.time)} · ${e.durationMs} ms · ${e.ok ? `${e.rows} row(s)` : 'failed'}\n\n`);
        md.appendCodeblock(e.sql, 'sql');
        if (e.error) md.appendText(e.error);
        item.tooltip = md;
        item.iconPath = new vscode.ThemeIcon(e.ok ? 'pass' : 'error', new vscode.ThemeColor(e.ok ? 'testing.iconPassed' : 'testing.iconFailed'));
        item.command = { command: 'ablDbManager.sql.openHistory', title: 'Open', arguments: [n] };
        item.contextValue = 'sqlHistory';
        return item;
      }
      case 'message': {
        const item = new vscode.TreeItem(n.text, vscode.TreeItemCollapsibleState.None);
        item.contextValue = 'message';
        return item;
      }
    }
  }

  getChildren(n?: QueryNode): QueryNode[] {
    if (!n) {
      const roots: QueryNode[] = [];
      const ws = this.workspaceDir;
      if (ws) roots.push({ kind: 'root', root: 'workspace', dir: ws });
      roots.push({ kind: 'root', root: 'personal', dir: this.personalDir }, { kind: 'historyRoot' });
      return roots;
    }
    if (n.kind === 'root' || n.kind === 'folder') {
      let entries: fs.Dirent[] = [];
      try {
        entries = fs.readdirSync(n.dir, { withFileTypes: true });
      } catch {
        // not created yet
      }
      const folders = entries.filter((e) => e.isDirectory() && !e.name.startsWith('.')).sort((a, b) => a.name.localeCompare(b.name));
      const files = entries.filter((e) => e.isFile() && /\.sql$/i.test(e.name)).sort((a, b) => a.name.localeCompare(b.name));
      const children: QueryNode[] = [
        ...folders.map((f) => ({ kind: 'folder' as const, root: n.root, dir: path.join(n.dir, f.name) })),
        ...files.map((f) => ({ kind: 'file' as const, root: n.root, file: path.join(n.dir, f.name) })),
      ];
      return children.length || n.kind === 'folder' ? children : [{ kind: 'message', text: 'No query yet: + to add one' }];
    }
    if (n.kind === 'historyRoot') {
      const entries = this.history.entries();
      return entries.length ? entries.map((entry, index) => ({ kind: 'history', index, entry })) : [{ kind: 'message', text: 'Statements run appear here' }];
    }
    return [];
  }

  getParent(): undefined {
    return undefined;
  }

  // ---- drag and drop: move queries and folders ----

  handleDrag(source: readonly QueryNode[], data: vscode.DataTransfer): void {
    const paths = source.flatMap((s) => (s.kind === 'file' ? [s.file] : s.kind === 'folder' ? [s.dir] : []));
    if (paths.length) data.set(QUERIES_MIME, new vscode.DataTransferItem(paths));
  }

  async handleDrop(target: QueryNode | undefined, data: vscode.DataTransfer): Promise<void> {
    const item = data.get(QUERIES_MIME);
    if (!item || !target) return;
    const dir = target.kind === 'root' || target.kind === 'folder' ? target.dir : target.kind === 'file' ? path.dirname(target.file) : undefined;
    if (!dir) return;
    const paths = item.value as string[];
    for (const p of paths) {
      const dest = path.join(dir, path.basename(p));
      // never into itself or a folder of its own
      if (dest === p || dir === p || dir.startsWith(p + path.sep)) continue;
      if (fs.existsSync(dest)) {
        void vscode.window.showWarningMessage(`ABL Database Manager: ${path.basename(p)} already exists in ${path.basename(dir)}`);
        continue;
      }
      fs.mkdirSync(dir, { recursive: true });
      await vscode.workspace.fs.rename(vscode.Uri.file(p), vscode.Uri.file(dest));
    }
    this.refresh();
  }

  dispose(): void {
    this.watcher?.dispose();
    for (const s of this.subscriptions) s.dispose();
    this.emitter.dispose();
  }
}
