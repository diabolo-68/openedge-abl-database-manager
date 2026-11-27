/** Logging interface; the vscode implementation lives in channelLogger.ts. */
export interface Logger {
  info(msg: string): void;
  warn(msg: string): void;
  error(msg: string | Error): void;
  debug(msg: string): void;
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
