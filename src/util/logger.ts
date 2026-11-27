import * as vscode from 'vscode';

/** Thin wrapper around a LogOutputChannel so the rest of the code does not depend on vscode directly. */
export interface Logger {
  info(msg: string): void;
  warn(msg: string): void;
  error(msg: string | Error): void;
  debug(msg: string): void;
}

export class ChannelLogger implements Logger, vscode.Disposable {
  readonly channel: vscode.LogOutputChannel;
  constructor(name = 'DataDigger') {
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

/** Logger used by tests and non-vscode code paths. */
export class MemoryLogger implements Logger {
  readonly lines: string[] = [];
  info(msg: string): void {
    this.lines.push(`INFO ${msg}`);
  }
  warn(msg: string): void {
    this.lines.push(`WARN ${msg}`);
  }
  error(msg: string | Error): void {
    this.lines.push(`ERROR ${msg instanceof Error ? msg.message : msg}`);
  }
  debug(msg: string): void {
    this.lines.push(`DEBUG ${msg}`);
  }
}
