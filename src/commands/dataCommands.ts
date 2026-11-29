import * as vscode from 'vscode';
import type { SessionManager } from '../backend/sessionManager';
import { TablePanel, TablePanelRegistry } from '../data/tablePanel';
import { useIndexPhrase } from '../query/queryBuilder';
import type { SchemaNode, TableRef } from '../schema/schemaTree';
import { pickSession } from '../util/pick';
import { asTableRef } from './schemaCommands';

/** Asks for project / database / table when the command is run from the palette */
export async function pickTable(sessions: SessionManager): Promise<TableRef | undefined> {
  const s = await pickSession(sessions);
  if (!s) return undefined;
  await s.ensureStarted();
  const dbs = s.databases().filter((d) => d.status?.connected);
  const db = dbs.length === 1 ? dbs[0].name : (await vscode.window.showQuickPick(dbs.map((d) => d.name), { placeHolder: 'Database' }));
  if (!db) return undefined;
  const tables = await s.schema.tables(db);
  const t = await vscode.window.showQuickPick(
    tables.map((x) => ({ label: x.name, description: x.label, detail: x.description || undefined })),
    { placeHolder: 'Table', matchOnDescription: true },
  );
  return t ? { sessionId: s.id, db, table: t.label } : undefined;
}

export function registerDataCommands(sessions: SessionManager, panels: TablePanelRegistry): vscode.Disposable[] {
  const open = async (arg?: unknown, forceNew = false): Promise<TablePanel | undefined> => {
    const ref = asTableRef(arg) ?? (await pickTable(sessions));
    if (!ref) return undefined;
    const s = sessions.get(ref.sessionId);
    if (!s) throw new Error(`unknown project ${ref.sessionId}`);
    await s.ensureStarted();
    return panels.open(s, ref, forceNew);
  };
  const wrap =
    (forceNew: boolean) =>
    async (arg?: unknown): Promise<TablePanel | undefined> => {
      try {
        return await open(arg, forceNew);
      } catch (e) {
        // e.g. no OpenEdge runtime, Restricted Mode, the backend cannot start
        void vscode.window.showErrorMessage(`ABL Database Manager: ${(e as Error).message}`);
        return undefined;
      }
    };
  return [
    vscode.commands.registerCommand('ablDbManager.openTable', wrap(false)),
    vscode.commands.registerCommand('ablDbManager.openTableInNewPanel', wrap(true)),
    vscode.commands.registerCommand('ablDbManager.insertIntoQuery', async (arg?: SchemaNode) => {
      if (!arg || (arg.kind !== 'field' && arg.kind !== 'index')) return;
      const ref = asTableRef(arg)!;
      const panel = panels.find(TablePanel.key(ref)) ?? (await open(ref));
      if (!panel) return;
      panel.reveal();
      panel.insert(arg.kind === 'field' ? arg.field.name : useIndexPhrase(arg.index.name));
    }),
    vscode.commands.registerCommand('ablDbManager.queryFromIndex', async (arg?: SchemaNode) => {
      if (!arg || arg.kind !== 'index') return;
      const ref = asTableRef(arg)!;
      const panel = panels.find(TablePanel.key(ref)) ?? (await open(ref));
      panel?.reveal();
      panel?.setQuery(arg.index.fields.map((f) => `${f.name} = `).join(' and ') + ` ${useIndexPhrase(arg.index.name)}`, false);
    }),
  ];
}
