import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { oneLine, queryFileName, queryFromHistory, safeName, uniqueName } from '../sql/queryFiles';
import type { QueryNode, QueryRootKind, SqlQueriesTree } from '../sql/sqlQueriesTree';
import type { RunRequest, SqlWorkbench } from '../sql/sqlWorkbench';
import type { Logger } from '../util/logger';

interface QueryArg {
  /** name of the new query / folder, or the new name (no prompt) */
  name?: string;
  /** where (no prompt) */
  root?: QueryRootKind;
  /** false: no confirmation */
  confirm?: boolean;
  /** database of a new query: {sessionId, db}, or null for none (no prompt) */
  target?: { sessionId: string; db: string } | null;
}

/** Commands of the SQL Queries view: stored queries (workspace / mine) and the history */
export function registerSqlQueryCommands(workbench: SqlWorkbench, tree: SqlQueriesTree, logger: Logger): vscode.Disposable[] {
  const wrap =
    <A, R>(fn: (node?: QueryNode, arg?: A) => Promise<R>) =>
    async (node?: QueryNode, arg?: A): Promise<R | undefined> => {
      try {
        return await fn(node, arg);
      } catch (e) {
        logger.error(e as Error);
        void vscode.window.showErrorMessage(`ABL Database Manager: ${(e as Error).message}`);
        return undefined;
      }
    };

  /** true when another project has a database with the same name: the -- @db line names the project too */
  const hasTwin = (db: string) => workbench.allDatabases().filter((x) => x.db.toLowerCase() === db.toLowerCase()).length > 1;

  /** The folder a new query / folder goes into */
  const folderOf = async (node?: QueryNode, arg?: QueryArg): Promise<string | undefined> => {
    if (node?.kind === 'root' || node?.kind === 'folder') return node.dir;
    if (node?.kind === 'file') return path.dirname(node.file);
    let root = arg?.root;
    if (!root) {
      const ws = tree.workspaceDir;
      const pick = ws
        ? await vscode.window.showQuickPick(
            [
              { label: 'Workspace queries', description: vscode.workspace.asRelativePath(ws), root: 'workspace' as const },
              { label: 'My queries', description: 'all workspaces', root: 'personal' as const },
            ],
            { placeHolder: 'Where' },
          )
        : { root: 'personal' as const };
      root = pick?.root;
    }
    return root ? tree.dirOf(root) : undefined;
  };

  const ask = async (title: string, value = '', arg?: QueryArg) =>
    arg?.name ??
    (await vscode.window.showInputBox({
      title,
      value,
      validateInput: (v) => (safeName(v.replace(/\.sql$/i, '')) ? undefined : 'Not a valid name'),
    }));

  const headerFor = async (arg?: QueryArg): Promise<string> => {
    let t = arg?.target;
    if (t === undefined) {
      const all = workbench.allDatabases();
      const pick = await vscode.window.showQuickPick(
        [{ label: 'No database', description: 'choose it when running', x: undefined }, ...all.map((x) => ({ label: x.db, description: x.session.label, x }))],
        { placeHolder: 'Database of the query (a -- @db line)' },
      );
      if (!pick) return '';
      t = pick.x ? { sessionId: pick.x.session.id, db: pick.x.db } : null;
    }
    if (!t) return '';
    const label = workbench.sessions.get(t.sessionId)?.label;
    return `-- @db ${hasTwin(t.db) && label ? `${label}/` : ''}${t.db}\n`;
  };

  const write = (dir: string, name: string, content: string): string => {
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, uniqueName(name.replace(/\.sql$/i, ''), fs.readdirSync(dir), '.sql'));
    fs.writeFileSync(file, content, 'utf8');
    tree.refresh();
    return file;
  };

  const historyDoc = async (n: QueryNode | undefined): Promise<vscode.TextDocument | undefined> => {
    if (n?.kind !== 'history') return undefined;
    const e = n.entry;
    const doc = await vscode.workspace.openTextDocument({ language: 'sql', content: queryFromHistory(e, hasTwin(e.db)) });
    if (workbench.sessions.get(e.sessionId)) await workbench.setTarget(doc.uri.toString(), { sessionId: e.sessionId, db: e.db });
    await vscode.window.showTextDocument(doc);
    return doc;
  };

  return [
    workbench.onDidRun(() => tree.refresh()),
    vscode.commands.registerCommand('ablDbManager.sql.queries.refresh', () => tree.refresh()),
    vscode.commands.registerCommand(
      'ablDbManager.sql.queries.new',
      wrap(async (node?: QueryNode, arg?: QueryArg) => {
        const dir = await folderOf(node, arg);
        if (!dir) return undefined;
        const name = await ask('Name of the new SQL query', '', arg);
        const file = name && queryFileName(name);
        if (!file) return undefined;
        const created = write(dir, file, `${await headerFor(arg)}SELECT TOP 100 * FROM PUB."Customer";\n`);
        if (arg?.name === undefined) await vscode.window.showTextDocument(vscode.Uri.file(created));
        return created;
      }),
    ),
    vscode.commands.registerCommand(
      'ablDbManager.sql.queries.newFolder',
      wrap(async (node?: QueryNode, arg?: QueryArg) => {
        const dir = await folderOf(node, arg);
        const name = dir && (await ask('Name of the new folder', '', arg));
        const safe = name && safeName(name);
        if (!dir || !safe) return undefined;
        const folder = path.join(dir, safe);
        fs.mkdirSync(folder, { recursive: true });
        tree.refresh();
        return folder;
      }),
    ),
    vscode.commands.registerCommand(
      'ablDbManager.sql.queries.rename',
      wrap(async (node?: QueryNode, arg?: QueryArg) => {
        if (node?.kind !== 'file' && node?.kind !== 'folder') return undefined;
        const from = node.kind === 'file' ? node.file : node.dir;
        const name = await ask('New name', path.basename(from).replace(/\.sql$/i, ''), arg);
        const safe = name && (node.kind === 'file' ? queryFileName(name) : safeName(name));
        if (!safe) return undefined;
        const to = path.join(path.dirname(from), safe);
        if (to === from) return to;
        // a change of case only is allowed (Windows)
        if (fs.existsSync(to) && to.toLowerCase() !== from.toLowerCase()) throw new Error(`${safe} already exists`);
        await vscode.workspace.fs.rename(vscode.Uri.file(from), vscode.Uri.file(to), { overwrite: false });
        tree.refresh();
        return to;
      }),
    ),
    vscode.commands.registerCommand(
      'ablDbManager.sql.queries.duplicate',
      wrap(async (node?: QueryNode) => {
        if (node?.kind !== 'file') return undefined;
        return write(path.dirname(node.file), `${path.basename(node.file, path.extname(node.file))} copy`, fs.readFileSync(node.file, 'utf8'));
      }),
    ),
    vscode.commands.registerCommand(
      'ablDbManager.sql.queries.delete',
      wrap(async (node?: QueryNode, arg?: QueryArg) => {
        if (node?.kind !== 'file' && node?.kind !== 'folder') return false;
        const target = node.kind === 'file' ? node.file : node.dir;
        if (arg?.confirm !== false) {
          const what = node.kind === 'folder' ? `the folder ${path.basename(target)} and its queries` : path.basename(target);
          const ok = await vscode.window.showWarningMessage(`Delete ${what}?`, { modal: true }, 'Delete');
          if (!ok) return false;
        }
        await vscode.workspace.fs.delete(vscode.Uri.file(target), { recursive: true, useTrash: arg?.confirm !== false });
        tree.refresh();
        return true;
      }),
    ),
    vscode.commands.registerCommand(
      'ablDbManager.sql.queries.run',
      wrap(async (node?: QueryNode, arg?: RunRequest) => {
        if (node?.kind !== 'file') return undefined;
        const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(node.file));
        await vscode.window.showTextDocument(doc, { preview: true });
        return workbench.run(doc, { ...arg, all: true });
      }),
    ),
    vscode.commands.registerCommand('ablDbManager.sql.openHistory', wrap(historyDoc)),
    vscode.commands.registerCommand(
      'ablDbManager.sql.history.rerun',
      wrap(async (node?: QueryNode, arg?: RunRequest) => {
        const doc = await historyDoc(node);
        return doc ? workbench.run(doc, { ...arg, all: true }) : undefined;
      }),
    ),
    vscode.commands.registerCommand(
      'ablDbManager.sql.history.save',
      wrap(async (node?: QueryNode, arg?: QueryArg) => {
        if (node?.kind !== 'history') return undefined;
        const dir = await folderOf(undefined, arg);
        if (!dir) return undefined;
        const name = await ask('Name of the query', oneLine(node.entry.sql, 40).replace(/[^\w\s-]/g, '').trim(), arg);
        const file = name && queryFileName(name);
        if (!file) return undefined;
        const created = write(dir, file, queryFromHistory(node.entry, hasTwin(node.entry.db)));
        if (arg?.name === undefined) await vscode.window.showTextDocument(vscode.Uri.file(created));
        return created;
      }),
    ),
    vscode.commands.registerCommand(
      'ablDbManager.sql.history.remove',
      wrap(async (node?: QueryNode) => {
        if (node?.kind !== 'history') return;
        await workbench.history.remove(node.index);
        tree.refresh();
      }),
    ),
    vscode.commands.registerCommand(
      'ablDbManager.sql.history.clear',
      wrap(async (_node?: QueryNode, arg?: QueryArg) => {
        if (arg?.confirm !== false) {
          const ok = await vscode.window.showWarningMessage('Clear the SQL history of this workspace?', { modal: true }, 'Clear');
          if (!ok) return;
        }
        await workbench.history.clear();
        tree.refresh();
      }),
    ),
  ];
}
