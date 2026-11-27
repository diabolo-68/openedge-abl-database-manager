import * as vscode from 'vscode';
import { ChannelLogger } from './util/logger';

export interface DataDiggerApi {
  readonly version: string;
}

export function activate(context: vscode.ExtensionContext): DataDiggerApi {
  const logger = new ChannelLogger();
  context.subscriptions.push(logger);
  logger.info(`DataDigger Reloaded ${context.extension.packageJSON.version} activating`);

  context.subscriptions.push(
    vscode.commands.registerCommand('datadigger.showLog', () => logger.show()),
    vscode.commands.registerCommand('datadigger.restartBackend', () => undefined),
  );

  return { version: context.extension.packageJSON.version as string };
}

export function deactivate(): void {
  // services are disposed through context.subscriptions
}
