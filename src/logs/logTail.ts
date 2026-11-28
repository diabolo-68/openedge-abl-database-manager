/**
 * Reads a growing .lg file: the whole file (or its last bytes for very large logs, with exact line numbers), then only
 * the appended complete lines. Detects truncated / recreated files. No vscode dependency (unit tested).
 */
import * as fs from 'node:fs';
import { LogEntry, countLines, parseLog } from './logParser';

/** Only the end of very large logfiles is loaded */
export const MAX_LOAD_BYTES = 50 * 1024 * 1024;

/** UTF-8, falling back to Latin-1 for logs written in a single-byte code page */
export function decodeLogText(buffer: Buffer): string {
  const text = buffer.toString('utf8');
  return text.includes('�') ? buffer.toString('latin1') : text;
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB'];
  let v = bytes / 1024;
  let u = 0;
  while (v >= 1024 && u < units.length - 1) {
    v /= 1024;
    u++;
  }
  return `${v.toFixed(1)} ${units[u]}`;
}

function readRange(file: string, start: number, end: number): Buffer {
  const buffer = Buffer.alloc(Math.max(0, end - start));
  const fd = fs.openSync(file, 'r');
  try {
    fs.readSync(fd, buffer, 0, buffer.length, start);
  } finally {
    fs.closeSync(fd);
  }
  return buffer;
}

function countNewlines(file: string, length: number): number {
  const fd = fs.openSync(file, 'r');
  try {
    const chunk = Buffer.alloc(1024 * 1024);
    let count = 0;
    for (let pos = 0; pos < length; pos += chunk.length) {
      const read = fs.readSync(fd, chunk, 0, Math.min(chunk.length, length - pos), pos);
      for (let i = 0; i < read; i++) if (chunk[i] === 0x0a) count++;
    }
    return count;
  } finally {
    fs.closeSync(fd);
  }
}

export class LogTail {
  /** bytes consumed (complete lines only) */
  offset = 0;
  /** line number of the next line */
  nextLine = 1;
  /** bytes at the start of the file that were not loaded */
  skippedBytes = 0;
  /** device / inode / creation time of the loaded file: a recreated file is reloaded */
  private identity = '';

  constructor(
    readonly file: string,
    private readonly maxLoadBytes = MAX_LOAD_BYTES,
  ) {}

  exists(): boolean {
    return fs.existsSync(this.file);
  }

  size(): number {
    return fs.statSync(this.file).size;
  }

  private static identityOf(st: fs.Stats): string {
    return `${st.dev}:${st.ino}:${Math.round(st.birthtimeMs)}`;
  }

  /** Reads the file from the start (or its last maxLoadBytes, starting on a complete line) */
  load(): LogEntry[] {
    this.offset = 0;
    this.nextLine = 1;
    this.skippedBytes = 0;
    this.identity = '';
    if (!this.exists()) return [];
    const st = fs.statSync(this.file);
    this.identity = LogTail.identityOf(st);
    const size = st.size;
    if (size > this.maxLoadBytes) {
      const windowStart = size - this.maxLoadBytes;
      const head = readRange(this.file, windowStart, Math.min(size, windowStart + 64 * 1024));
      const nl = head.indexOf(0x0a);
      this.offset = nl >= 0 ? windowStart + nl + 1 : windowStart;
      this.skippedBytes = this.offset;
      this.nextLine = countNewlines(this.file, this.offset) + 1;
    }
    return this.readTo(size);
  }

  /** 'reload' when the file was truncated or recreated, otherwise the new complete lines */
  poll(): LogEntry[] | 'reload' {
    if (!this.exists()) return this.identity ? 'reload' : [];
    const st = fs.statSync(this.file);
    // created since the load, truncated, or replaced by a new file (prolog, database recreated)
    if (!this.identity || st.size < this.offset || LogTail.identityOf(st) !== this.identity) return 'reload';
    return st.size > this.offset ? this.readTo(st.size) : [];
  }

  private readTo(size: number): LogEntry[] {
    const buffer = readRange(this.file, this.offset, size);
    // a partial last line is read once OpenEdge has finished writing it
    const consumed = buffer.lastIndexOf(0x0a) + 1;
    if (consumed === 0) return [];
    const text = decodeLogText(buffer.subarray(0, consumed));
    const entries = parseLog(text, this.nextLine);
    this.offset += consumed;
    this.nextLine += countLines(text);
    return entries;
  }
}
