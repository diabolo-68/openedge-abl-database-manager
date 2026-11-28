import * as path from 'node:path';
import * as vscode from 'vscode';
import { ProjectRegistry } from './config/projectRegistry';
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
import { FavouritesStore, SavedQueryStore } from './state/favourites';
import { HistoryStore, LayoutStore } from './state/stores';
import { SchemaNode, SchemaTreeProvider } from './schema/schemaTree';
import { ChannelLogger } from './util/channelLogger';
import { pickSession } from './util/pick';

export interface DataDiggerApi {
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
}

let sessionsRef: SessionManager | undefined;

export async function activate(context: vscode.ExtensionContext): Promise<DataDiggerApi> {
  const logger = new ChannelLogger();
  context.subscriptions.push(logger);
  const version = context.extension.packageJSON.version as string;
  logger.info(`DataDigger Reloaded ${version} activating`);

  const projects = new ProjectRegistry(logger);
  const workRoot = path.join((context.storageUri ?? context.globalStorageUri).fsPath, 'backend');
  const sessions = new SessionManager(projects, path.join(context.extensionPath, 'abl'), workRoot, logger);
  sessionsRef = sessions;
  const statusBar = new StatusBar(sessions);
  context.subscriptions.push(projects, sessions, statusBar);

  context.subscriptions.push(
    vscode.commands.registerCommand('datadigger.showLog', () => logger.show()),
    vscode.commands.registerCommand('datadigger.restartBackend', async (arg?: unknown) => {
      const s = await pickSession(sessions, arg);
      if (!s) return;
      await vscode.window.withProgress(
        { location: vscode.ProgressLocation.Notification, title: `Restarting DataDigger backend for ${s.label}` },
        () => s.restart().catch((e) => void vscode.window.showErrorMessage(`DataDigger: ${(e as Error).message}`)),
      );
    }),
    vscode.commands.registerCommand('datadigger.showBackendLog', async (arg?: unknown) => {
      const s = await pickSession(sessions, arg);
      if (s?.logFile) await vscode.window.showTextDocument(vscode.Uri.file(s.logFile));
      else void vscode.window.showInformationMessage('DataDigger: backend not started yet');
    }),
  );

  const favourites = new FavouritesStore(context.globalState);
  const savedQueries = new SavedQueryStore(context.globalState);
  const tree = new SchemaTreeProvider(sessions, context.workspaceState, favourites);
  const view = vscode.window.createTreeView<SchemaNode>('datadigger.schema', { treeDataProvider: tree, showCollapseAll: true });
  context.subscriptions.push(
    tree,
    view,
    ...registerSchemaCommands(sessions, tree, view),
    vscode.commands.registerCommand('datadigger.focus', () => vscode.commands.executeCommand('datadigger.schema.focus')),
  );

  const panels = new TablePanelRegistry({
    extensionUri: context.extensionUri,
    layouts: new LayoutStore(context.globalState),
    history: new HistoryStore(context.globalState, () => vscode.workspace.getConfiguration('datadigger.query').get<number>('historySize', 20)),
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
    ...registerProductivityCommands(sessions, panels, tree, favourites, savedQueries, logger),
    ...registerCodegenCommands(sessions, panels, logger),
    ...registerEnvironmentCommands(sessions, tree, context.globalStorageUri.fsPath),
    ...registerToolCommands(sessions, path.join(context.extensionPath, 'abl'), context.globalStorageUri.fsPath, logger),
    monitors,
    ...registerMonitorCommands(sessions, tree, monitors, context.extensionUri, logger),
  );

  context.subscriptions.push(
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration('datadigger.hooks') || e.affectsConfiguration('datadigger.backend.extraParameters')) void sessions.configurationChanged();
    }),
  );

  await projects.refresh();
  return { version, projects, sessions, statusBar, tree, panels, editors, favourites, savedQueries, monitors };
}

export async function deactivate(): Promise<void> {
  await sessionsRef?.stopAll();
}
