import * as vscode from 'vscode';
import type { Logger } from './logger';

export class ChannelLogger implements Logger, vscode.Disposable {
  readonly channel: vscode.LogOutputChannel;
  constructor(name = 'ABL Database Manager') {
    this.channel = vscode.window.createOutputChannel(name, { log: true });
  }
  info(msg: string): void {
    this.channel.info(msg);
  }
  warn(msg: string): void {
    this.channel.warn(msg);
  }
  error(msg: string | Error): void {
    this.channel.error(msg instanceof Error ? (msg.stack ?? msg.message) : msg);
  }
  debug(msg: string): void {
    this.channel.debug(msg);
  }
  show(): void {
    this.channel.show(true);
  }
  dispose(): void {
    this.channel.dispose();
  }
}

