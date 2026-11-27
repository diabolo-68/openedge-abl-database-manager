import * as vscode from 'vscode';
import type { DatabaseInfo, ProjectSession, SessionManager } from '../backend/sessionManager';
import { filterTables, needsFieldNames } from './tableFilter';
import type { FieldInfo, IndexInfo, TableInfo } from './types';

export type SchemaNode =
  | { kind: 'project'; session: ProjectSession }
  | { kind: 'db'; session: ProjectSession; db: DatabaseInfo }
  | { kind: 'table'; session: ProjectSession; db: string; table: TableInfo }
  | { kind: 'fields'; session: ProjectSession; db: string; table: string }
  | { kind: 'indexes'; session: ProjectSession; db: string; table: string }
  | { kind: 'field'; session: ProjectSession; db: string; table: string; field: FieldInfo }
  | { kind: 'index'; session: ProjectSession; db: string; table: string; index: IndexInfo }
  | { kind: 'indexField'; name: string; descending: boolean }
  | { kind: 'message'; text: string; tooltip?: string; command?: vscode.Command; icon?: string };

/** Command argument carried by table/field nodes (also accepted by the commands from the palette). */
export interface TableRef {
  sessionId: string;
  db: string;
  table: string;
  field?: string;
}

export function tableRef(node: SchemaNode): TableRef | undefined {
  switch (node.kind) {
    case 'table':
      return { sessionId: node.session.id, db: node.db, table: node.table.name };
    case 'field':
      return { sessionId: node.session.id, db: node.db, table: node.table, field: node.field.name };
    case 'fields':
    case 'indexes':
    case 'index':
      return { sessionId: node.session.id, db: node.db, table: node.table };
    default:
      return undefined;
  }
}

export function fieldDescription(f: FieldInfo): string {
  return `${f.type}${f.extent > 0 ? `[${f.extent}]` : ''}  ${f.format}`;
}

export function indexDescription(i: IndexInfo): string {
  const flags = [i.primary && 'primary', i.unique && 'unique', i.word && 'word', !i.active && 'INACTIVE'].filter(Boolean);
  return `${flags.join(' ')}  (${i.fields.map((f) => f.name + (f.descending ? ' desc' : '')).join(', ')})`;
}

export class SchemaTreeProvider implements vscode.TreeDataProvider<SchemaNode>, vscode.Disposable {
  private readonly emitter = new vscode.EventEmitter<SchemaNode | undefined | void>();
  readonly onDidChangeTreeData = this.emitter.event;
  private readonly subs: vscode.Disposable[] = [];
  private _filter = '';

  constructor(
    private readonly sessions: SessionManager,
    private readonly state: vscode.Memento,
  ) {
    this._filter = state.get<string>('datadigger.tableFilter', '');
    this.subs.push(sessions.onDidChange(() => this.refresh()));
    this.subs.push(
      vscode.workspace.onDidChangeConfiguration((e) => {
        if (e.affectsConfiguration('datadigger.tables')) this.refresh();
      }),
    );
  }

  get filter(): string {
    return this._filter;
  }

  setFilter(text: string): void {
    this._filter = text.trim();
    void this.state.update('datadigger.tableFilter', this._filter);
    this.refresh();
  }

  refresh(node?: SchemaNode): void {
    this.emitter.fire(node);
  }

  private options() {
    const cfg = vscode.workspace.getConfiguration('datadigger.tables');
    return { showHidden: cfg.get<boolean>('showHidden', false), showSystem: cfg.get<boolean>('showSystem', false) };
  }

  getTreeItem(node: SchemaNode): vscode.TreeItem {
    const C = vscode.TreeItemCollapsibleState;
    switch (node.kind) {
      case 'project': {
        const item = new vscode.TreeItem(node.session.label, C.Expanded);
        item.description = node.session.project?.activeProfile;
        item.contextValue = 'project';
        item.iconPath = new vscode.ThemeIcon('project');
        item.tooltip = node.session.id;
        return item;
      }
      case 'db': {
        const st = node.db.status;
        const item = new vscode.TreeItem(node.db.name, C.Collapsed);
        item.id = `${node.session.id}|${node.db.name}`;
        item.contextValue = st?.connected ? 'db.connected' : 'db.disconnected';
        item.description = st?.connected
          ? [st.readOnly || node.db.readOnly ? 'read-only' : '', st.dbType && st.dbType !== 'PROGRESS' ? st.dbType : ''].filter(Boolean).join(' ')
          : st?.error
            ? 'not connected (error)'
            : node.session.state === 'ready'
              ? 'not connected'
              : '';
        item.iconPath = new vscode.ThemeIcon(st?.connected ? 'database' : 'debug-disconnect', st?.error ? new vscode.ThemeColor('errorForeground') : undefined);
        item.tooltip = new vscode.MarkdownString(
          [`**${node.db.name}**`, `\`${node.db.connect}\``, st?.physicalName && `Physical: ${st.physicalName}`, st?.codepage && `Codepage: ${st.codepage}`, st?.error && `⚠️ ${st.error}`]
            .filter(Boolean)
            .join('\n\n'),
        );
        return item;
      }
      case 'table': {
        const t = node.table;
        const item = new vscode.TreeItem(t.name, C.Collapsed);
        item.id = `${node.session.id}|${node.db}|${t.name}`;
        item.description = [t.label && t.label !== t.name ? t.label : '', t.hidden ? 'hidden' : '', t.frozen ? 'frozen' : ''].filter(Boolean).join(' · ');
        item.tooltip = new vscode.MarkdownString([`**${node.db}.${t.name}**`, t.description, t.dumpName && `Dump name: ${t.dumpName}`].filter(Boolean).join('\n\n'));
        item.contextValue = t.system ? 'table.system' : 'table';
        item.command = { command: 'datadigger.openTable', title: 'Open table', arguments: [tableRef(node)] };
        item.iconPath = new vscode.ThemeIcon(t.vst ? 'pulse' : t.system ? 'gear' : 'table');
        return item;
      }
      case 'fields': {
        const item = new vscode.TreeItem('Fields', C.Collapsed);
        item.iconPath = new vscode.ThemeIcon('symbol-field');
        item.contextValue = 'fields';
        return item;
      }
      case 'indexes': {
        const item = new vscode.TreeItem('Indexes', C.Collapsed);
        item.iconPath = new vscode.ThemeIcon('key');
        item.contextValue = 'indexes';
        return item;
      }
      case 'field': {
        const f = node.field;
        const item = new vscode.TreeItem(f.name, C.None);
        item.description = fieldDescription(f);
        item.contextValue = 'field';
        item.iconPath = new vscode.ThemeIcon(f.mandatory ? 'symbol-key' : 'symbol-field');
        item.tooltip = new vscode.MarkdownString(
          [
            `**${f.name}** ${f.type}${f.extent ? `[${f.extent}]` : ''}`,
            `Format: \`${f.format}\``,
            f.label && `Label: ${f.label}`,
            f.columnLabel && f.columnLabel !== f.label && `Column label: ${f.columnLabel}`,
            `Initial: \`${f.initial ?? '?'}\``,
            f.mandatory && 'Mandatory',
            f.description,
            f.help && `Help: ${f.help}`,
          ]
            .filter(Boolean)
            .join('\n\n'),
        );
        return item;
      }
      case 'index': {
        const i = node.index;
        const item = new vscode.TreeItem(i.name, C.Collapsed);
        item.description = indexDescription(i);
        item.contextValue = 'index';
        item.iconPath = new vscode.ThemeIcon(i.primary ? 'star-full' : 'key', !i.active ? new vscode.ThemeColor('errorForeground') : undefined);
        item.tooltip = i.description || undefined;
        return item;
      }
      case 'indexField': {
        const item = new vscode.TreeItem(node.name, C.None);
        item.description = node.descending ? 'descending' : 'ascending';
        item.iconPath = new vscode.ThemeIcon(node.descending ? 'arrow-down' : 'arrow-up');
        return item;
      }
      case 'message': {
        const item = new vscode.TreeItem(node.text, C.None);
        item.tooltip = node.tooltip;
        item.command = node.command;
        item.iconPath = node.icon ? new vscode.ThemeIcon(node.icon) : undefined;
        item.contextValue = 'message';
        return item;
      }
    }
  }

  async getChildren(node?: SchemaNode): Promise<SchemaNode[]> {
    try {
      return await this.children(node);
    } catch (e) {
      return [{ kind: 'message', text: (e as Error).message.split('\n')[0], tooltip: (e as Error).message, icon: 'error' }];
    }
  }

  private dbNodes(session: ProjectSession): SchemaNode[] {
    if (session.state === 'configError' || session.state === 'noRuntime') {
      return [{ kind: 'message', text: session.error ?? session.state, tooltip: session.error, icon: 'warning' }];
    }
    const dbs = session.databases();
    if (!dbs.length) return [{ kind: 'message', text: 'No dbConnections in openedge-project.json', icon: 'info' }];
    return dbs.map((db) => ({ kind: 'db', session, db }));
  }

  private async children(node?: SchemaNode): Promise<SchemaNode[]> {
    if (!node) {
      const list = this.sessions.list();
      if (list.length === 1) return this.dbNodes(list[0]);
      return list.map((session) => ({ kind: 'project', session }));
    }
    switch (node.kind) {
      case 'project':
        return this.dbNodes(node.session);
      case 'db': {
        const s = node.session;
        await s.ensureStarted();
        const db = s.database(node.db.name) ?? node.db;
        if (!db.status?.connected) {
          return [
            {
              kind: 'message',
              text: db.status?.error ? `Not connected: ${db.status.error.split('\n')[0]}` : 'Not connected',
              tooltip: db.status?.error,
              icon: 'plug',
              command: { command: 'datadigger.connectDb', title: 'Connect', arguments: [{ sessionId: s.id, db: db.name }] },
            },
          ];
        }
        const opts = this.options();
        const all = await s.schema.tables(db.name, opts.showSystem);
        const fieldsByTable = needsFieldNames(this._filter) ? await s.schema.fieldNames(db.name) : undefined;
        const tables = filterTables(all, this._filter, { ...opts, fieldsByTable });
        if (!tables.length) return [{ kind: 'message', text: this._filter ? `No table matches "${this._filter}"` : 'No tables', icon: 'filter' }];
        return tables.map((table) => ({ kind: 'table', session: s, db: db.name, table }));
      }
      case 'table':
        return [
          { kind: 'fields', session: node.session, db: node.db, table: node.table.name },
          { kind: 'indexes', session: node.session, db: node.db, table: node.table.name },
        ];
      case 'fields':
        return (await node.session.schema.fields(node.db, node.table)).map((field) => ({ ...node, kind: 'field', field }));
      case 'indexes':
        return (await node.session.schema.indexes(node.db, node.table)).map((index) => ({ ...node, kind: 'index', index }));
      case 'index':
        return node.index.fields.map((f) => ({ kind: 'indexField', name: f.name, descending: f.descending }));
      default:
        return [];
    }
  }

  dispose(): void {
    this.emitter.dispose();
    for (const s of this.subs) s.dispose();
  }
}
