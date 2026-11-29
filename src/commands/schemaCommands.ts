import * as vscode from 'vscode';
import type { SessionManager } from '../backend/sessionManager';
import type { SchemaNode, SchemaTreeProvider, TableRef } from '../schema/schemaTree';
import { tableRef } from '../schema/schemaTree';
import { pickSession } from '../util/pick';
import { TABLE_TYPES, TableType, effectiveTableTypes } from '../schema/tableFilter';

/** Table types shown in the tree (ablDbManager.tables.types + the older showHidden / showSystem) */
function currentTableTypes(): TableType[] {
  const cfg = vscode.workspace.getConfiguration('ablDbManager.tables');
  return effectiveTableTypes(cfg.get<string[]>('types'), cfg.get<boolean>('showHidden', false), cfg.get<boolean>('showSystem', false));
}

/** Writes ablDbManager.tables.types and retires the older settings */
async function setTableTypes(types: readonly TableType[]): Promise<void> {
  const cfg = vscode.workspace.getConfiguration('ablDbManager.tables');
  const ordered = TABLE_TYPES.map((t) => t.type).filter((t) => types.includes(t));
  for (const old of ['showHidden', 'showSystem']) {
    const i = cfg.inspect<boolean>(old);
    if (i?.globalValue !== undefined) await cfg.update(old, undefined, vscode.ConfigurationTarget.Global);
    if (i?.workspaceValue !== undefined) await cfg.update(old, undefined, vscode.ConfigurationTarget.Workspace);
  }
  await cfg.update('types', ordered, vscode.ConfigurationTarget.Global);
}


interface DbArg {
  sessionId: string;
  db: string;
}

function asDbArg(arg: unknown): DbArg | undefined {
  if (!arg || typeof arg !== 'object') return undefined;
  const n = arg as SchemaNode & Partial<DbArg>;
  if (n.kind === 'db') return { sessionId: n.session.id, db: n.db.name };
  if (typeof n.sessionId === 'string' && typeof n.db === 'string') return { sessionId: n.sessionId, db: n.db };
  return undefined;
}

/** Accepts a tree node or a TableRef */
export function asTableRef(arg: unknown): TableRef | undefined {
  if (!arg || typeof arg !== 'object') return undefined;
  if ('kind' in arg) return tableRef(arg as SchemaNode);
  const r = arg as Partial<TableRef>;
  if (r.sessionId && r.db && r.table) return r as TableRef;
  return undefined;
}

async function pickDb(sessions: SessionManager, arg: unknown, onlyConnected: boolean | undefined): Promise<DbArg | undefined> {
  const direct = asDbArg(arg);
  if (direct) return direct;
  const s = await pickSession(sessions, arg);
  if (!s) return undefined;
  const dbs = s.databases().filter((d) => onlyConnected === undefined || !!d.status?.connected === onlyConnected);
  if (dbs.length === 1) return { sessionId: s.id, db: dbs[0].name };
  const p = await vscode.window.showQuickPick(
    dbs.map((d) => ({ label: d.name, description: d.connect })),
    { placeHolder: 'Database' },
  );
  return p ? { sessionId: s.id, db: p.label } : undefined;
}

export function registerSchemaCommands(sessions: SessionManager, tree: SchemaTreeProvider, view: vscode.TreeView<SchemaNode>): vscode.Disposable[] {
  const updateDescription = () => {
    view.description = tree.filter ? `filter: ${tree.filter}` : undefined;
  };
  updateDescription();
  return [
    vscode.commands.registerCommand('ablDbManager.refresh', async () => {
      for (const s of sessions.list()) s.schema.clear();
      // retry the failed connections of the running backends
      await vscode.commands.executeCommand('ablDbManager.checkConnections', { onlyStarted: true });
      tree.refresh();
    }),
    vscode.commands.registerCommand('ablDbManager.filterTables', async (text?: string) => {
      const value =
        typeof text === 'string'
          ? text
          : await vscode.window.showInputBox({
              title: 'Filter tables',
              value: tree.filter,
              prompt: 'Part of a name, a comma separated list, wildcards (* ?), or field:<name> for tables containing a field',
            });
      if (value === undefined) return;
      tree.setFilter(value);
      updateDescription();
    }),
    vscode.commands.registerCommand('ablDbManager.clearTableFilter', () => {
      tree.setFilter('');
      updateDescription();
    }),
    vscode.commands.registerCommand('ablDbManager.toggleHiddenTables', async () => {
      const types = currentTableTypes();
      await setTableTypes(types.includes('hidden') ? types.filter((t) => t !== 'hidden') : [...types, 'hidden']);
    }),
    vscode.commands.registerCommand('ablDbManager.toggleSystemTables', async () => {
      const types = currentTableTypes();
      const on = types.includes('metaschema') || types.includes('vst');
      await setTableTypes(on ? types.filter((t) => t !== 'metaschema' && t !== 'vst') : [...types, 'metaschema', 'vst']);
    }),
    vscode.commands.registerCommand('ablDbManager.selectTableTypes', async (arg?: { types?: TableType[] }) => {
      let types = arg?.types;
      if (!types) {
        const current = new Set(currentTableTypes());
        const picks = await vscode.window.showQuickPick(
          TABLE_TYPES.map((t) => ({ label: t.label, description: t.detail, type: t.type, picked: current.has(t.type) })),
          { canPickMany: true, title: 'Table types shown in the ABL Database Manager tree' },
        );
        if (!picks) return undefined;
        types = picks.map((p) => p.type);
      }
      await setTableTypes(types);
      return currentTableTypes();
    }),
    vscode.commands.registerCommand('ablDbManager.filterFields', async (arg?: SchemaNode | { sessionId: string; db: string; table: string; filter?: string }) => {
      const ref = arg && 'kind' in arg ? tableRef(arg) : arg;
      if (!ref) return undefined;
      const current = tree.fieldFilter(ref.sessionId, ref.db, ref.table);
      const value =
        arg && !('kind' in arg) && arg.filter !== undefined
          ? arg.filter
          : await vscode.window.showInputBox({
              title: `Filter the fields of ${ref.table}`,
              value: current && !current.fromTableFilter ? current.text : '',
              prompt: 'Part of a field name or label, a comma separated list, wildcards (* ?). Empty: all fields',
            });
      if (value === undefined) return undefined;
      tree.setFieldFilter(ref.sessionId, ref.db, ref.table, value);
      return value.trim();
    }),
    vscode.commands.registerCommand('ablDbManager.clearFieldFilter', (arg?: SchemaNode) => {
      const ref = arg && 'kind' in arg ? tableRef(arg) : undefined;
      if (ref) tree.setFieldFilter(ref.sessionId, ref.db, ref.table, '');
    }),
    vscode.commands.registerCommand('ablDbManager.connectDb', async (arg?: unknown) => {
      const target = await pickDb(sessions, arg, false);
      if (!target) return;
      const s = sessions.get(target.sessionId)!;
      const st = await s.connectDb(target.db);
      if (!st.connected) void vscode.window.showErrorMessage(`ABL Database Manager: cannot connect ${target.db}: ${st.error}`);
      tree.refresh();
      return st;
    }),
    vscode.commands.registerCommand('ablDbManager.disconnectDb', async (arg?: unknown) => {
      const target = await pickDb(sessions, arg, true);
      if (!target) return;
      await sessions.get(target.sessionId)!.disconnectDb(target.db);
      tree.refresh();
    }),
    vscode.commands.registerCommand('ablDbManager.copyName', async (arg?: unknown) => {
      const ref = asTableRef(arg);
      if (!ref) return;
      const text = ref.field ? `${ref.table}.${ref.field}` : `${ref.db}.${ref.table}`;
      await vscode.env.clipboard.writeText(text);
      return text;
    }),
  ];
}
