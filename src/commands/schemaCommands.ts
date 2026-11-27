import * as vscode from 'vscode';
import type { SessionManager } from '../backend/sessionManager';
import type { SchemaNode, SchemaTreeProvider, TableRef } from '../schema/schemaTree';
import { tableRef } from '../schema/schemaTree';
import { pickSession } from '../util/pick';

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
    vscode.commands.registerCommand('datadigger.refresh', async () => {
      for (const s of sessions.list()) s.schema.clear();
      tree.refresh();
    }),
    vscode.commands.registerCommand('datadigger.filterTables', async (text?: string) => {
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
    vscode.commands.registerCommand('datadigger.clearTableFilter', () => {
      tree.setFilter('');
      updateDescription();
    }),
    vscode.commands.registerCommand('datadigger.toggleHiddenTables', async () => {
      const cfg = vscode.workspace.getConfiguration('datadigger.tables');
      await cfg.update('showHidden', !cfg.get<boolean>('showHidden'), vscode.ConfigurationTarget.Global);
    }),
    vscode.commands.registerCommand('datadigger.toggleSystemTables', async () => {
      const cfg = vscode.workspace.getConfiguration('datadigger.tables');
      await cfg.update('showSystem', !cfg.get<boolean>('showSystem'), vscode.ConfigurationTarget.Global);
    }),
    vscode.commands.registerCommand('datadigger.connectDb', async (arg?: unknown) => {
      const target = await pickDb(sessions, arg, false);
      if (!target) return;
      const s = sessions.get(target.sessionId)!;
      const st = await s.connectDb(target.db);
      if (!st.connected) void vscode.window.showErrorMessage(`DataDigger: cannot connect ${target.db}: ${st.error}`);
      tree.refresh();
      return st;
    }),
    vscode.commands.registerCommand('datadigger.disconnectDb', async (arg?: unknown) => {
      const target = await pickDb(sessions, arg, true);
      if (!target) return;
      await sessions.get(target.sessionId)!.disconnectDb(target.db);
      tree.refresh();
    }),
    vscode.commands.registerCommand('datadigger.copyName', async (arg?: unknown) => {
      const ref = asTableRef(arg);
      if (!ref) return;
      const text = ref.field ? `${ref.table}.${ref.field}` : `${ref.db}.${ref.table}`;
      await vscode.env.clipboard.writeText(text);
      return text;
    }),
    vscode.commands.registerCommand('datadigger.openDataDictionary', async () => {
      const all = await vscode.commands.getCommands(true);
      if (all.includes('abl.dataDictionary')) await vscode.commands.executeCommand('abl.dataDictionary');
      else void vscode.window.showInformationMessage('The Data Dictionary is opened through the OpenEdge ABL extension (RiversideSoftware.openedge-abl-lsp), which is not installed.');
    }),
  ];
}
