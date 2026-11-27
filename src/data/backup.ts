import * as fs from 'node:fs';
import * as path from 'node:path';

export interface BackupRecord {
  rowid: string;
  values: Record<string, unknown>;
}

export interface BackupFile {
  db: string;
  table: string;
  action: 'update' | 'delete';
  timestamp: string;
  records: BackupRecord[];
}

function stamp(d: Date): string {
  const p = (n: number, l = 2) => String(n).padStart(l, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}-${p(d.getMilliseconds(), 3)}`;
}

/** Writes the records as they were before an update / delete. Returns the file path. */
export function writeBackup(folder: string, db: string, table: string, action: BackupFile['action'], records: BackupRecord[], now = new Date()): string {
  fs.mkdirSync(folder, { recursive: true });
  const safe = (s: string) => s.replace(/[^\w.-]/g, '_');
  let file = path.join(folder, `${safe(db)}.${safe(table)}.${stamp(now)}.${action}.json`);
  for (let i = 1; fs.existsSync(file); i++) file = file.replace(/(\.\d+)?\.json$/, `.${i}.json`);
  const content: BackupFile = { db, table, action, timestamp: now.toISOString(), records };
  fs.writeFileSync(file, JSON.stringify(content, null, 2), 'utf8');
  return file;
}
