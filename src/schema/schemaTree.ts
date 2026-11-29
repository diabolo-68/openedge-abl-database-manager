import * as vscode from 'vscode';
import type { DatabaseInfo, ProjectSession, SessionManager } from '../backend/sessionManager';
import { effectiveTableTypes, fieldTermsOf, filterFields, filterTables, needsFieldNames, needsSystemTables, tableType } from './tableFilter';
import type { FieldInfo, IndexInfo, SequenceInfo, TableInfo } from './types';
import type { FavouritesStore } from '../state/favourites';
import { DbGroup, DbMember, databaseKey, groupDatabases, projectList } from './dbGroups';
import { maskPassword, needsCredentials } from '../config/workspaceDatabases';
import { isServerConnection } from '../dbadmin/dbServer';
import { RESTRICTED_MODE_HINT, UntrustedWorkspaceError } from '../util/trust';

export type SchemaNode =
  | { kind: 'favRoot' }
  | { kind: 'favGroup'; group: string }
  | { kind: 'project'; session: ProjectSession }
  /** a database; when grouped, session/db are the project used to browse it and group lists every project using it */
  | { kind: 'db'; session: ProjectSession; db: DatabaseInfo; dbGroup?: DbGroup<ProjectSession> }
  | { kind: 'table'; session: ProjectSession; db: string; table: TableInfo; favGroup?: string }
  | { kind: 'fields'; session: ProjectSession; db: string; table: string }
  | { kind: 'indexes'; session: ProjectSession; db: string; table: string }
  | { kind: 'field'; session: ProjectSession; db: string; table: string; field: FieldInfo }
  | { kind: 'index'; session: ProjectSession; db: string; table: string; index: IndexInfo }
  | { kind: 'indexField'; name: string; descending: boolean }
  | { kind: 'sequences'; session: ProjectSession; db: string }
  | { kind: 'sequence'; session: ProjectSession; db: string; sequence: SequenceInfo }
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
  /** field filters of the Fields nodes, per session|db|table */
  private readonly fieldFilters = new Map<string, string>();

  constructor(
    private readonly sessions: SessionManager,
    private readonly state: vscode.Memento,
    private readonly favourites?: FavouritesStore,
  ) {
    this._filter = state.get<string>('ablDbManager.tableFilter', '');
    this.subs.push(sessions.onDidChange(() => this.refresh()));
    this.subs.push(
      vscode.workspace.onDidChangeConfiguration((e) => {
        if (e.affectsConfiguration('ablDbManager.tables') || e.affectsConfiguration('ablDbManager.tree')) this.refresh();
      }),
    );
  }

  get filter(): string {
    return this._filter;
  }

  setFilter(text: string): void {
    this._filter = text.trim();
    void this.state.update('ablDbManager.tableFilter', this._filter);
    this.refresh();
  }

  private fieldKey(sessionId: string, db: string, table: string): string {
    return `${sessionId}|${db}|${table}`.toLowerCase();
  }

  /** Field filter of a table: its own, or the field: terms of the table filter */
  fieldFilter(sessionId: string, db: string, table: string): { text: string; fromTableFilter: boolean } | undefined {
    const own = this.fieldFilters.get(this.fieldKey(sessionId, db, table));
    if (own) return { text: own, fromTableFilter: false };
    const fromTables = fieldTermsOf(this._filter);
    return fromTables ? { text: fromTables, fromTableFilter: true } : undefined;
  }

  setFieldFilter(sessionId: string, db: string, table: string, text: string): void {
    const k = this.fieldKey(sessionId, db, table);
    if (text.trim()) this.fieldFilters.set(k, text.trim());
    else this.fieldFilters.delete(k);
    this.refresh();
  }

  refresh(node?: SchemaNode): void {
    this.emitter.fire(node);
  }

  private options() {
    const cfg = vscode.workspace.getConfiguration('ablDbManager.tables');
    const types = effectiveTableTypes(cfg.get<string[]>('types'), cfg.get<boolean>('showHidden', false), cfg.get<boolean>('showSystem', false));
    return { types, includeSystem: needsSystemTables(types) };
  }

  getTreeItem(node: SchemaNode): vscode.TreeItem {
    const C = vscode.TreeItemCollapsibleState;
    switch (node.kind) {
      case 'favRoot': {
        const item = new vscode.TreeItem('Favourites', C.Expanded);
        item.id = 'fav-root';
        item.iconPath = new vscode.ThemeIcon('star-full');
        item.contextValue = 'favRoot';
        return item;
      }
      case 'favGroup': {
        const item = new vscode.TreeItem(node.group, C.Expanded);
        item.id = `fav|${node.group}`;
        item.iconPath = new vscode.ThemeIcon('folder');
        item.contextValue = 'favGroup';
        item.description = String(this.favourites?.tables(node.group).length ?? 0);
        return item;
      }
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
        const item = new vscode.TreeItem(node.dbGroup ? node.dbGroup.name : node.db.name, C.Collapsed);
        item.id = node.dbGroup ? `db|${node.dbGroup.key}` : `${node.session.id}|${node.db.name}`;
        item.contextValue =
          (st?.connected ? (node.session.tenantOf(node.db.name) !== undefined ? 'db.connected.mt' : 'db.connected') : 'db.disconnected') +
          (node.session.id.startsWith('quick-connections|') ? '.quick' : '') +
          (node.session.hasCredentials(node.db.name) ? '.cred' : '') +
          // a client-server database on this machine: its server can be started / stopped
          (isServerConnection(node.db.connect) ? '.server' : '');
        const state = st?.connected
          ? [
              st.readOnly || node.db.readOnly ? 'read-only' : '',
              st.dbType && st.dbType !== 'PROGRESS' ? st.dbType : '',
              node.session.tenantOf(node.db.name) ? `tenant ${node.session.tenantOf(node.db.name)}` : '',
            ]
              .filter(Boolean)
              .join(' ')
          : node.session.releasedFor(node.db.name)
            ? `in use by the ${node.session.releasedFor(node.db.name)}`
            : st?.error
            ? 'not connected (error)'
            : node.session.state === 'ready'
              ? 'not connected'
              : '';
        // grouped view: the projects using the database follow its name
        item.description = node.dbGroup ? [projectList(node.dbGroup.members), state].filter(Boolean).join(' · ') : state;
        item.iconPath = new vscode.ThemeIcon(st?.connected ? 'database' : 'debug-disconnect', st?.error ? new vscode.ThemeColor('errorForeground') : undefined);
        const monitorWarnings = node.session.warningsOf(node.db.name);
        if (monitorWarnings.length) {
          item.description = `⚠ ${monitorWarnings[0]}${monitorWarnings.length > 1 ? ` (+${monitorWarnings.length - 1})` : ''} · ${item.description}`;
          item.iconPath = new vscode.ThemeIcon('warning', new vscode.ThemeColor('list.warningForeground'));
        }
        const used = node.dbGroup
          ? [
              `Used by ${node.dbGroup.members.length} project${node.dbGroup.members.length > 1 ? 's' : ''}:`,
              node.dbGroup.members
                .map((m) => `- ${m.project}${m.profile !== 'default' ? ` (${m.profile})` : ''}${m.name !== node.dbGroup!.name ? ` as **${m.name}**` : ''}: \`${maskPassword(m.connect)}\`${m === node.dbGroup!.primary ? ' — browsed through this project' : ''}`)
                .join('\n'),
            ].join('\n\n')
          : `\`${maskPassword(node.db.connect)}\``;
        item.tooltip = new vscode.MarkdownString(
          [`**${node.dbGroup ? node.dbGroup.name : node.db.name}**`, used, st?.physicalName && `Physical: ${st.physicalName}`, st?.codepage && `Codepage: ${st.codepage}`, st?.error && `⚠️ ${st.error}`]
            .filter(Boolean)
            .join('\n\n'),
        );
        return item;
      }
      case 'table': {
        const t = node.table;
        const sql = tableType(t) === 'sql';
        const item = new vscode.TreeItem(t.name, C.Collapsed);
        item.id = `${node.favGroup ? `fav|${node.favGroup}|` : ''}${node.session.id}|${node.db}|${t.name}`;
        item.description = [node.favGroup ? node.db : '', t.label && t.label !== t.name ? t.label : '', sql ? 'SQL catalog' : t.hidden ? 'hidden' : '', t.frozen ? 'frozen' : '']
          .filter(Boolean)
          .join(' · ');
        item.tooltip = new vscode.MarkdownString(
          [
            `**${node.db}.${sql ? `${t.owner ?? 'SYSPROGRESS'}.` : ''}${t.name}**`,
            sql && 'SQL catalog table: its schema can be browsed, its data only through SQL (ABL cannot read it).',
            t.description,
            t.dumpName && `Dump name: ${t.dumpName}`,
          ]
            .filter(Boolean)
            .join('\n\n'),
        );
        if (sql) {
          item.contextValue = 'sqltable';
          item.iconPath = new vscode.ThemeIcon('database');
          return item;
        }
        item.contextValue = (t.system ? 'table.system' : 'table') + (node.favGroup ? '.fav' : this.favourites?.isFavourite(t.name) ? '.starred' : '');
        item.command = { command: 'ablDbManager.openTable', title: 'Open table', arguments: [tableRef(node)] };
        item.iconPath = new vscode.ThemeIcon(t.vst ? 'pulse' : t.system ? 'gear' : 'table');
        return item;
      }
      case 'fields': {
        const ff = this.fieldFilter(node.session.id, node.db, node.table);
        // a field filter (own, or field:xxx in the table filter) shows the matching fields at once
        const item = new vscode.TreeItem('Fields', ff ? C.Expanded : C.Collapsed);
        item.iconPath = new vscode.ThemeIcon(ff ? 'filter' : 'symbol-field');
        item.contextValue = ff && !ff.fromTableFilter ? 'fields.filtered' : 'fields';
        if (ff) {
          item.description = `filter: ${ff.text}`;
          item.id = `${node.session.id}|${node.db}|${node.table}|fields|${ff.text}`;
        }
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
      case 'sequences': {
        const item = new vscode.TreeItem('Sequences', C.Collapsed);
        item.id = `${node.session.id}|${node.db}|#sequences`;
        item.iconPath = new vscode.ThemeIcon('list-ordered');
        item.contextValue = 'sequences';
        return item;
      }
      case 'sequence': {
        const q = node.sequence;
        const item = new vscode.TreeItem(q.name, C.None);
        item.description = q.current === null ? '?' : String(q.current);
        item.iconPath = new vscode.ThemeIcon('symbol-number');
        item.contextValue = 'sequence';
        item.tooltip = new vscode.MarkdownString(
          `**${q.name}** = ${q.current ?? '?'}\n\nInitial ${q.initial}, increment ${q.increment}, min ${q.min}, max ${q.max ?? '?'}${q.cycle ? ', cycles' : ''}`,
        );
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
      if (!node && !vscode.workspace.isTrusted) {
        // Restricted Mode: the configuration is shown, nothing is started
        const trust: SchemaNode = {
          kind: 'message',
          text: RESTRICTED_MODE_HINT,
          tooltip: 'ABL Database Manager runs the startup procedures, propath and hooks of the workspace in OpenEdge sessions. Click to manage workspace trust.',
          icon: 'shield',
          command: { command: 'workbench.trust.manage', title: 'Manage Workspace Trust' },
        };
        return [trust, ...(await this.children(node))];
      }
      return await this.children(node);
    } catch (e) {
      const untrusted = e instanceof UntrustedWorkspaceError;
      return [
        {
          kind: 'message',
          text: untrusted ? RESTRICTED_MODE_HINT : (e as Error).message.split('\n')[0],
          tooltip: (e as Error).message,
          icon: untrusted ? 'shield' : 'error',
          command: untrusted ? { command: 'workbench.trust.manage', title: 'Manage Workspace Trust' } : undefined,
        },
      ];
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

  /** One node per physical database, with the projects using it (several projects in the workspace) */
  private groupedDbNodes(sessions: ProjectSession[]): SchemaNode[] {
    const members: DbMember<ProjectSession>[] = [];
    const problems: SchemaNode[] = [];
    for (const s of sessions) {
      if (s.state === 'configError' || s.state === 'noRuntime' || !s.project) {
        problems.push({ kind: 'message', text: `${s.label}: ${s.error ?? s.state}`, tooltip: s.error, icon: 'warning' });
        continue;
      }
      for (const db of s.databases()) {
        members.push({
          session: s,
          project: s.label,
          profile: s.project.activeProfile,
          rootDir: s.project.rootDir,
          name: db.name,
          connect: db.connect,
          connected: s.state === 'ready' && !!db.status?.connected,
          ready: s.state === 'ready',
        });
      }
    }
    const groups = groupDatabases(members);
    if (!groups.length && !problems.length) return [{ kind: 'message', text: 'No dbConnections in openedge-project.json', icon: 'info' }];
    return [
      ...groups.map((group): SchemaNode => ({
        kind: 'db',
        session: group.primary.session,
        db: group.primary.session.database(group.primary.name)!,
        dbGroup: group,
      })),
      ...problems,
    ];
  }

  private async children(node?: SchemaNode): Promise<SchemaNode[]> {
    if (!node) {
      const list = this.sessions.list();
      const favs: SchemaNode[] = this.favourites?.groups().some((g) => this.favourites!.tables(g).length) ? [{ kind: 'favRoot' }] : [];
      if (list.length === 1) return [...favs, ...this.dbNodes(list[0])];
      if (vscode.workspace.getConfiguration('ablDbManager.tree').get<string>('groupBy', 'database') === 'project') {
        return [...favs, ...list.map((session): SchemaNode => ({ kind: 'project', session }))];
      }
      return [...favs, ...this.groupedDbNodes(list)];
    }
    switch (node.kind) {
      case 'favRoot':
        return (this.favourites?.groups() ?? []).filter((g) => this.favourites!.tables(g).length).map((group) => ({ kind: 'favGroup', group }));
      case 'favGroup':
        return this.favouriteTables(node.group);
      case 'project':
        return this.dbNodes(node.session);
      case 'db': {
        const s = node.session;
        await s.ensureStarted();
        const db = s.database(node.db.name) ?? node.db;
        if (!db.status?.connected && s.releasedFor(db.name)) {
          return [{ kind: 'message', text: `Single-user database in use by the ${s.releasedFor(db.name)} — reconnected when it is closed`, icon: 'lock' }];
        }
        if (!db.status?.connected && needsCredentials(db.status?.error)) {
          return [
            {
              kind: 'message',
              text: 'User ID and password needed — click to enter them',
              tooltip: db.status?.error,
              icon: 'key',
              command: { command: 'ablDbManager.setCredentials', title: 'Enter credentials', arguments: [{ sessionId: s.id, db: db.name }] },
            },
          ];
        }
        if (!db.status?.connected) {
          return [
            {
              kind: 'message',
              text: db.status?.error ? `Not connected: ${db.status.error.split('\n')[0]}` : 'Not connected',
              tooltip: db.status?.error,
              icon: 'plug',
              command: { command: 'ablDbManager.connectDb', title: 'Connect', arguments: [{ sessionId: s.id, db: db.name }] },
            },
          ];
        }
        const opts = this.options();
        const all = await s.schema.tables(db.name, opts.includeSystem);
        const fieldsByTable = needsFieldNames(this._filter) ? await s.schema.fieldNames(db.name) : undefined;
        const tables = filterTables(all, this._filter, { types: opts.types, fieldsByTable });
        // the Sequences node is not a table: shown after the tables, hidden while filtering
        const seqNode: SchemaNode[] =
          !this._filter && vscode.workspace.getConfiguration('ablDbManager.tables').get<boolean>('showSequences', true) ? [{ kind: 'sequences', session: s, db: db.name }] : [];
        if (!tables.length) return [{ kind: 'message', text: this._filter ? `No table matches "${this._filter}"` : 'No tables', icon: 'filter' }, ...seqNode];
        return [...tables.map((table): SchemaNode => ({ kind: 'table', session: s, db: db.name, table })), ...seqNode];
      }
      case 'table':
        return [
          { kind: 'fields', session: node.session, db: node.db, table: node.table.name },
          { kind: 'indexes', session: node.session, db: node.db, table: node.table.name },
        ];
      case 'fields': {
        const ff = this.fieldFilter(node.session.id, node.db, node.table);
        const all = await node.session.schema.fields(node.db, node.table);
        const fields = filterFields(all, ff?.text);
        if (!fields.length) return [{ kind: 'message', text: `No field matches "${ff?.text}"`, icon: 'filter' }];
        return fields.map((field) => ({ ...node, kind: 'field', field }));
      }
      case 'indexes':
        return (await node.session.schema.indexes(node.db, node.table)).map((index) => ({ ...node, kind: 'index', index }));
      case 'index':
        return node.index.fields.map((f) => ({ kind: 'indexField', name: f.name, descending: f.descending }));
      case 'sequences': {
        const seqs = await node.session.request<SequenceInfo[]>('schema.getSequences', { db: node.db });
        if (!seqs.length) return [{ kind: 'message', text: 'No sequences', icon: 'info' }];
        return seqs.map((sequence) => ({ kind: 'sequence', session: node.session, db: node.db, sequence }));
      }
      default:
        return [];
    }
  }

  /** Resolves favourite table names in every connected database (database independent favourites) */
  private async favouriteTables(group: string): Promise<SchemaNode[]> {
    const names = this.favourites?.tables(group) ?? [];
    const out: SchemaNode[] = [];
    for (const name of names) {
      let found = false;
      const seen = new Set<string>();
      for (const s of this.sessions.list()) {
        if (s.state !== 'ready') continue;
        for (const db of s.databases().filter((d) => d.status?.connected)) {
          // a database shared by several projects is listed once
          const key = (s.project && databaseKey(db.connect, s.project.rootDir)) ?? `${s.id}|${db.name}`;
          if (seen.has(key)) continue;
          seen.add(key);
          const t = await s.schema.table(db.name, name).catch(() => undefined);
          if (t) {
            out.push({ kind: 'table', session: s, db: db.name, table: t, favGroup: group });
            found = true;
          }
        }
      }
      if (!found) out.push({ kind: 'message', text: `${name} (not connected)`, icon: 'circle-slash' });
    }
    return out;
  }

  dispose(): void {
    this.emitter.dispose();
    for (const s of this.subs) s.dispose();
  }
}
