import * as os from 'node:os';
import * as vscode from 'vscode';
import type { ProjectSession } from '../backend/sessionManager';
import type { SchemaNode } from '../schema/schemaTree';
import { sqlConfig } from '../sql/sqlConnections';
import { RunRequest, SqlWorkbench, isSqlDocument } from '../sql/sqlWorkbench';
import { connectionSetting, planSqlExplorer, sqlTarget } from '../sql/sqlTarget';
import { selectStatement, updateStatisticsSql } from '../sql/statements';
import type { Logger } from '../util/logger';
import { pickSession } from '../util/pick';
import { requireTrust } from '../util/trust';

interface DbArg {
  sessionId?: string;
  db?: string;
  table?: string;
  value?: boolean;
  /** sqlexp: false returns the plan without starting it */
  launch?: boolean;
}

export function registerSqlCommands(workbench: SqlWorkbench, logger: Logger): vscode.Disposable[] {
  const { sessions, connections } = workbench;

  const wrap =
    <A, R>(fn: (arg?: A) => Promise<R>) =>
    async (arg?: A): Promise<R | undefined> => {
      try {
        return await fn(arg);
      } catch (e) {
        logger.error(e as Error);
        void vscode.window.showErrorMessage(`ABL Database Manager: ${(e as Error).message}`);
        return undefined;
      }
    };

  /** A database from a tree node, a {sessionId, db} argument, the active SQL editor or a pick */
  const dbOf = async (arg?: SchemaNode | DbArg): Promise<{ session: ProjectSession; db: string; table?: string } | undefined> => {
    const node = arg as SchemaNode | undefined;
    if (node && 'kind' in node) {
      if (node.kind === 'db') return { session: node.session, db: node.db.name };
      if (node.kind === 'table') return { session: node.session, db: node.db, table: node.table.name };
    }
    const a = arg as DbArg | undefined;
    if (a?.sessionId && a.db) {
      const session = sessions.get(a.sessionId);
      return session ? { session, db: a.db, table: a.table } : undefined;
    }
    const doc = vscode.window.activeTextEditor?.document;
    if (isSqlDocument(doc)) {
      const t = workbench.targetOf(doc);
      if (t) return t;
    }
    const session = await pickSession(sessions, a?.sessionId);
    if (!session) return undefined;
    const dbs = session.databases();
    const db = dbs.length === 1 ? dbs[0].name : await vscode.window.showQuickPick(dbs.map((d) => d.name), { placeHolder: 'Database' });
    return db ? { session, db } : undefined;
  };

  const docOf = async (uri?: string): Promise<vscode.TextDocument | undefined> => {
    if (uri) return vscode.workspace.openTextDocument(vscode.Uri.parse(uri));
    const doc = vscode.window.activeTextEditor?.document;
    if (!isSqlDocument(doc)) throw new Error('Open a .sql editor first');
    return doc;
  };

  const run = (all: boolean, explain = false) =>
    wrap(async (arg?: RunRequest) => {
      const doc = await docOf(arg?.uri);
      if (!doc) return undefined;
      const editor = vscode.window.visibleTextEditors.find((e) => e.document === doc);
      return workbench.run(doc, { ...arg, all: all || arg?.all, explain: explain || arg?.explain }, arg?.offset === undefined && !all ? editor?.selection : undefined);
    });

  /** The open connection of a database (commit, rollback, cancel need one) */
  const openConnection = async (arg?: DbArg) => {
    const t = await dbOf(arg);
    const c = t && connections.find(t.session.id, t.db);
    if (!c) throw new Error(`No SQL connection${t ? ` to ${t.db}` : ''}: run a statement first`);
    return c;
  };

  return [
    vscode.commands.registerCommand(
      'ablDbManager.sql.newQuery',
      wrap(async (arg?: SchemaNode | DbArg) => {
        const t = await dbOf(arg);
        if (!t) return undefined;
        let columns: string[] | undefined;
        if (t.table) {
          try {
            columns = (await t.session.schema.fields(t.db, t.table)).map((f) => f.name);
          } catch {
            columns = undefined;
          }
        }
        // the project in the header only when another project has a database with the same name
        const twins = workbench.allDatabases().filter((x) => x.db.toLowerCase() === t.db.toLowerCase()).length > 1;
        const header = `-- @db ${twins ? `${t.session.label}/` : ''}${t.db}\n`;
        const body = t.table ? `${selectStatement(t.table, columns)};\n` : 'SELECT TOP 100 * FROM PUB."Customer";\n';
        const doc = await vscode.workspace.openTextDocument({ language: 'sql', content: header + body });
        await workbench.setTarget(doc.uri.toString(), { sessionId: t.session.id, db: t.db });
        const editor = await vscode.window.showTextDocument(doc);
        editor.selection = new vscode.Selection(doc.positionAt(header.length), doc.positionAt(header.length));
        return doc;
      }),
    ),
    vscode.commands.registerCommand('ablDbManager.sql.run', run(false)),
    vscode.commands.registerCommand('ablDbManager.sql.runAll', run(true)),
    vscode.commands.registerCommand('ablDbManager.sql.explain', run(false, true)),
    vscode.commands.registerCommand(
      'ablDbManager.sql.updateStatistics',
      wrap(async (arg?: SchemaNode | DbArg) => {
        const t = await dbOf(arg);
        if (!t?.table) throw new Error('Choose a table in the Databases view');
        const c = await connections.get(t.session, t.db);
        await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: `Updating the SQL statistics of ${t.table}…` }, () =>
          c.engine.execute(updateStatisticsSql(t.table!)),
        );
        if (!c.autoCommit) {
          c.inTransaction = true;
          connections.markChanged(c);
        }
        void vscode.window.showInformationMessage(`ABL Database Manager: SQL statistics of ${t.table} updated${c.autoCommit ? '' : ' (commit to keep them)'}`);
        return true;
      }),
    ),
    vscode.commands.registerCommand(
      'ablDbManager.sql.selectDatabase',
      wrap(async (arg?: { uri?: string }) => {
        const doc = await docOf(arg?.uri);
        return doc ? workbench.pickTarget(doc) : undefined;
      }),
    ),
    vscode.commands.registerCommand(
      'ablDbManager.sql.cancel',
      wrap(async (arg?: DbArg) => workbench.cancel(await openConnection(arg))),
    ),
    vscode.commands.registerCommand(
      'ablDbManager.sql.commit',
      wrap(async (arg?: DbArg) => workbench.endTransaction(await openConnection(arg), true)),
    ),
    vscode.commands.registerCommand(
      'ablDbManager.sql.rollback',
      wrap(async (arg?: DbArg) => workbench.endTransaction(await openConnection(arg), false)),
    ),
    vscode.commands.registerCommand(
      'ablDbManager.sql.setAutoCommit',
      wrap(async (arg?: DbArg) => {
        const c = await openConnection(arg);
        await workbench.setAutoCommit(c, arg?.value ?? !c.autoCommit);
        return c.autoCommit;
      }),
    ),
    vscode.commands.registerCommand(
      'ablDbManager.sql.disconnect',
      wrap(async (arg?: SchemaNode | DbArg) => {
        const t = await dbOf(arg);
        if (!t) return;
        const c = connections.find(t.session.id, t.db);
        if (c?.inTransaction) {
          const ok = await vscode.window.showWarningMessage(`${t.db} has changes that are not committed: they are rolled back.`, { modal: true }, 'Roll back and disconnect');
          if (!ok) return;
        }
        await connections.disconnect(t.session.id, t.db);
      }),
    ),
    vscode.commands.registerCommand(
      'ablDbManager.sql.setCredentials',
      wrap(async (arg?: SchemaNode | DbArg) => {
        const t = await dbOf(arg);
        if (!t) return;
        const user = await vscode.window.showInputBox({ title: `SQL user ID for ${t.db}`, value: connectionSetting(sqlConfig().connections, t.db)?.user ?? os.userInfo().username, ignoreFocusOut: true });
        if (user === undefined) return;
        const password = await vscode.window.showInputBox({ title: `SQL password of ${user}`, password: true, ignoreFocusOut: true });
        if (password === undefined) return;
        await connections.setCredentials(t.session, t.db, { user, password });
        void vscode.window.showInformationMessage(`ABL Database Manager: SQL user ID and password of ${t.db} stored in VS Code's secret storage`);
      }),
    ),
    vscode.commands.registerCommand(
      'ablDbManager.sql.forgetCredentials',
      wrap(async (arg?: SchemaNode | DbArg) => {
        const t = await dbOf(arg);
        if (t) await connections.setCredentials(t.session, t.db, undefined);
      }),
    ),
    vscode.commands.registerCommand(
      'ablDbManager.sql.openSqlExplorer',
      wrap(async (arg?: SchemaNode | DbArg) => {
        requireTrust(vscode.workspace.isTrusted, 'start the SQL Explorer');
        const t = await dbOf(arg);
        if (!t) return undefined;
        const dlc = t.session.dlc;
        const conn = t.session.database(t.db);
        if (!dlc || !conn) throw new Error('No OpenEdge runtime / connection for this database');
        const setting = connectionSetting(sqlConfig().connections, t.db);
        const target = sqlTarget(t.db, conn.connect, setting);
        const stored = await connections.storedUser(t.session, t.db);
        const plan = planSqlExplorer({
          platform: process.platform,
          dlc,
          target,
          user: setting?.user ?? stored ?? os.userInfo().username,
          term: vscode.workspace.getConfiguration('ablDbManager.tools').get<string>('terminalType'),
        });
        logger.info(`SQL Explorer ${t.db}: ${plan.executable} ${plan.args.join(' ')}`);
        if ((arg as DbArg | undefined)?.launch === false) return { plan };
        const terminal = vscode.window.createTerminal({
          name: `SQL Explorer · ${t.db}`,
          shellPath: plan.executable,
          shellArgs: plan.args,
          cwd: t.session.project?.rootDir,
          env: { DLC: dlc },
          iconPath: new vscode.ThemeIcon('database'),
        });
        terminal.show();
        return { plan, terminal };
      }),
    ),
  ];
}
