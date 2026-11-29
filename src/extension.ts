import * as path from 'node:path';
import * as vscode from 'vscode';
import { ProjectRegistry } from './config/projectRegistry';
import { ExtraConnections } from './config/extraConnections';
import { CredentialStore } from './backend/credentials';
import { registerConnectionCommands } from './commands/connectionCommands';
import { SessionManager } from './backend/sessionManager';
import { StatusBar } from './statusBar';
import { registerSchemaCommands } from './commands/schemaCommands';
import { registerDataCommands } from './commands/dataCommands';
import { TablePanelRegistry } from './data/tablePanel';
import { EditorRegistry, backupFolderFor, registerRowCommands } from './commands/rowCommands';
import { writeBackup } from './data/backup';
import { registerExportCommands } from './commands/exportCommands';
import { registerProductivityCommands } from './commands/productivityCommands';
import { registerCodegenCommands } from './commands/codegenCommands';
import { registerEnvironmentCommands } from './commands/environmentCommands';
import { registerToolCommands } from './commands/toolCommands';
import { MonitorRegistry, registerMonitorCommands } from './commands/monitorCommands';
import { registerLogCommands } from './commands/logCommands';
import { registerDbAdminCommands } from './commands/dbAdminCommands';
import { FavouritesStore, SavedQueryStore } from './state/favourites';
import { CachedStore, HistoryStore, LayoutStore, ViewStore } from './state/stores';
import { SchemaNode, SchemaTreeProvider } from './schema/schemaTree';
import { ChannelLogger } from './util/channelLogger';
import { pickSession } from './util/pick';
import { registerSqlCommands } from './commands/sqlCommands';
import { registerSqlQueryCommands } from './commands/sqlQueryCommands';
import { registerSqlLanguage } from './sql/sqlLanguage';
import { QueryNode, SqlQueriesTree } from './sql/sqlQueriesTree';
import { SqlConnectionManager } from './sql/sqlConnections';
import { DEFAULT_HISTORY_SIZE, SqlHistory } from './sql/sqlHistory';
import { SqlWorkbench } from './sql/sqlWorkbench';

export interface DatabaseManagerApi {
  readonly version: string;
  readonly projects: ProjectRegistry;
  readonly sessions: SessionManager;
  readonly statusBar: StatusBar;
  readonly tree: SchemaTreeProvider;
  readonly panels: TablePanelRegistry;
  readonly editors: EditorRegistry;
  readonly favourites: FavouritesStore;
  readonly savedQueries: SavedQueryStore;
  readonly monitors: MonitorRegistry;
  readonly sql: SqlWorkbench;
  readonly sqlQueries: SqlQueriesTree;
}

let sessionsRef: SessionManager | undefined;

export async function activate(context: vscode.ExtensionContext): Promise<DatabaseManagerApi> {
  const logger = new ChannelLogger();
  context.subscriptions.push(logger);
  const version = context.extension.packageJSON.version as string;
  logger.info(`OpenEdge ABL - Database Manager ${version} activating`);

  const projects = new ProjectRegistry(logger);
  // every store reads through one write-through cache of globalState
  const globalStore = new CachedStore(context.globalState);
  const workRoot = path.join((context.storageUri ?? context.globalStorageUri).fsPath, 'backend');
  const credentials = new CredentialStore(context.secrets, globalStore);
  const sessions = new SessionManager(projects, path.join(context.extensionPath, 'abl'), workRoot, logger, credentials);
  const extras = new ExtraConnections(projects, logger);
  sessionsRef = sessions;
  const statusBar = new StatusBar(sessions);
  context.subscriptions.push(projects, sessions, statusBar, extras);

  context.subscriptions.push(
    vscode.commands.registerCommand('ablDbManager.showLog', () => logger.show()),
    vscode.commands.registerCommand('ablDbManager.restartBackend', async (arg?: unknown) => {
      const s = await pickSession(sessions, arg);
      if (!s) return;
      await vscode.window.withProgress(
        { location: vscode.ProgressLocation.Notification, title: `Restarting ABL Database Manager backend for ${s.label}` },
        () => s.restart().catch((e) => void vscode.window.showErrorMessage(`ABL Database Manager: ${(e as Error).message}`)),
      );
    }),
    vscode.commands.registerCommand('ablDbManager.showBackendLog', async (arg?: unknown) => {
      const s = await pickSession(sessions, arg);
      if (s?.logFile) await vscode.window.showTextDocument(vscode.Uri.file(s.logFile));
      else void vscode.window.showInformationMessage('ABL Database Manager: backend not started yet');
    }),
  );

  const favourites = new FavouritesStore(globalStore);
  const savedQueries = new SavedQueryStore(globalStore);
  const views = new ViewStore(globalStore);
  const tree = new SchemaTreeProvider(sessions, context.workspaceState, favourites);
  const view = vscode.window.createTreeView<SchemaNode>('ablDbManager.schema', { treeDataProvider: tree, showCollapseAll: true });
  context.subscriptions.push(
    tree,
    view,
    ...registerSchemaCommands(sessions, tree, view),
    vscode.commands.registerCommand('ablDbManager.focus', () => vscode.commands.executeCommand('ablDbManager.schema.focus')),
  );

  const panels = new TablePanelRegistry({
    extensionUri: context.extensionUri,
    layouts: new LayoutStore(globalStore),
    history: new HistoryStore(globalStore, () => vscode.workspace.getConfiguration('ablDbManager.query').get<number>('historySize', 20)),
    logger,
    onBeforeUpdate: (panel, records) => {
      const folder = backupFolderFor(panel, context.globalStorageUri.fsPath);
      if (folder) writeBackup(folder, panel.ref.db, panel.ref.table, 'update', records);
    },
  });
  const editors = new EditorRegistry();
  const monitors = new MonitorRegistry();
  context.subscriptions.push(
    panels,
    editors,
    ...registerDataCommands(sessions, panels),
    ...registerRowCommands(panels, editors, context.extensionUri, context.globalStorageUri.fsPath, logger),
    ...registerExportCommands(sessions, panels, logger),
    ...registerProductivityCommands(sessions, panels, tree, favourites, savedQueries, views, logger),
    ...registerCodegenCommands(sessions, panels, logger),
    ...registerEnvironmentCommands(sessions, tree, context.globalStorageUri.fsPath),
    ...registerToolCommands(sessions, path.join(context.extensionPath, 'abl'), context.globalStorageUri.fsPath, logger),
    monitors,
    ...registerMonitorCommands(sessions, tree, monitors, context.extensionUri, logger),
    ...registerConnectionCommands(sessions, tree, credentials, logger),
    ...registerLogCommands(sessions, context.extensionUri, globalStore),
    ...registerDbAdminCommands(sessions, tree, logger, context.extensionUri),
  );

  const sqlConnections = new SqlConnectionManager(path.join(context.extensionPath, 'java', 'sql-helper.jar'), credentials, logger);
  const sqlHistory = new SqlHistory(context.workspaceState, () => vscode.workspace.getConfiguration('ablDbManager.sql').get<number>('historySize', DEFAULT_HISTORY_SIZE));
  const sql = new SqlWorkbench(sessions, sqlConnections, sqlHistory, context.workspaceState, context.extensionUri, logger);
  const sqlQueries = new SqlQueriesTree(sqlHistory, path.join(context.globalStorageUri.fsPath, 'sql'));
  const sqlQueriesView = vscode.window.createTreeView<QueryNode>('ablDbManager.sqlQueries', { treeDataProvider: sqlQueries, dragAndDropController: sqlQueries, canSelectMany: true });
  context.subscriptions.push(sqlConnections, sql, sqlQueries, sqlQueriesView, ...registerSqlCommands(sql, logger), ...registerSqlLanguage(sql, logger), ...registerSqlQueryCommands(sql, sqlQueries, logger));

  context.subscriptions.push(
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration('ablDbManager.hooks') || e.affectsConfiguration('ablDbManager.backend.extraParameters')) {
        void sessions.configurationChanged().catch((err) => logger.error(err as Error));
      }
    }),
  );

  await projects.refresh();
  extras.update();
  const startupCheck = () => {
    if (!vscode.workspace.isTrusted || !vscode.workspace.getConfiguration('ablDbManager').get<boolean>('checkConnectionsOnStartup', false)) return;
    // start every backend now: failed connections show up in the tree before anything is expanded
    void Promise.all(sessions.list().map((s) => s.ensureStarted().catch(() => undefined))).then(() => tree.refresh());
  };
  startupCheck();
  // Restricted Mode ends: the backends may start now
  context.subscriptions.push(
    vscode.workspace.onDidGrantWorkspaceTrust(() => {
      tree.refresh();
      startupCheck();
    }),
  );
  return { version, projects, sessions, statusBar, tree, panels, editors, favourites, savedQueries, monitors, sql, sqlQueries };
}

export async function deactivate(): Promise<void> {
  await sessionsRef?.stopAll();
}
