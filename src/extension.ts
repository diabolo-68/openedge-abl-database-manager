import * as path from 'node:path';
import * as vscode from 'vscode';
import { ProjectRegistry } from './config/projectRegistry';
import { SessionManager } from './backend/sessionManager';
import { StatusBar } from './statusBar';
import { ChannelLogger } from './util/channelLogger';
import { pickSession } from './util/pick';

export interface DataDiggerApi {
  readonly version: string;
  readonly projects: ProjectRegistry;
  readonly sessions: SessionManager;
  readonly statusBar: StatusBar;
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
    vscode.commands.registerCommand('datadigger.focus', () => logger.show()),
  );

  await projects.refresh();
  return { version, projects, sessions, statusBar };
}

export async function deactivate(): Promise<void> {
  await sessionsRef?.stopAll();
}
