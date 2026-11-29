import * as vscode from 'vscode';
import type { ProjectSession, SessionManager } from '../backend/sessionManager';
import { databaseLogPath } from '../config/localDatabase';
import { LogPanel } from '../logs/logPanel';
import type { LogDatabase } from '../logs/messages';
import type { SchemaNode } from '../schema/schemaTree';
import type { KeyValueStore } from '../state/stores';
import { pickSession } from '../util/pick';

interface DbArg {
  sessionId?: string;
  db?: string;
}

/** The .lg file of a database of a project (throws for a database on another machine) */
export function logFileOf(session: ProjectSession, db: string): string {
  const d = session.database(db);
  if (!d || !session.project) throw new Error(`unknown database ${db}`);
  return databaseLogPath({ platform: process.platform, connect: d.connect, rootDir: session.project.rootDir, physicalName: d.status?.physicalName });
}

/** Every local database of the workspace, once per log file (several projects can use one database) */
export function localDatabaseLogs(sessions: SessionManager): LogDatabase[] {
  const byFile = new Map<string, { file: string; names: Set<string>; projects: string[] }>();
  for (const s of sessions.list()) {
    for (const d of s.databases()) {
      let file: string;
      try {
        file = logFileOf(s, d.name);
      } catch {
        continue; // on another machine
      }
      const key = process.platform === 'win32' ? file.toLowerCase() : file;
      let e = byFile.get(key);
      if (!e) {
        e = { file, names: new Set<string>(), projects: [] };
        byFile.set(key, e);
      }
      e.names.add(d.name);
      e.projects.push(s.label);
    }
  }
  return [...byFile.values()]
    .map((e) => ({ file: e.file, label: `${[...e.names].join(' / ')} — ${e.projects.join(', ')}` }))
    .sort((a, b) => a.label.localeCompare(b.label));
}

export function registerLogCommands(sessions: SessionManager, extensionUri: vscode.Uri, store: KeyValueStore): vscode.Disposable[] {
  const target = async (arg?: SchemaNode | DbArg): Promise<{ session: ProjectSession; db: string } | undefined> => {
    const node = arg as SchemaNode | undefined;
    if (node && 'kind' in node && node.kind === 'db') return { session: node.session, db: node.db.name };
    const a = arg as DbArg | undefined;
    const session = await pickSession(sessions, a?.sessionId);
    if (!session) return undefined;
    let db = a?.db;
    if (!db) {
      const dbs = session.databases();
      db = dbs.length === 1 ? dbs[0].name : await vscode.window.showQuickPick(dbs.map((d) => d.name), { placeHolder: 'Database' });
    }
    return db ? { session, db } : undefined;
  };

  return [
    vscode.commands.registerCommand('ablDbManager.openDatabaseLog', async (arg?: SchemaNode | DbArg): Promise<LogPanel | undefined> => {
      try {
        const t = await target(arg);
        if (!t) return undefined;
        const file = logFileOf(t.session, t.db);
        return LogPanel.show(file, { extensionUri, store, databases: () => localDatabaseLogs(sessions) });
      } catch (e) {
        void vscode.window.showErrorMessage(`ABL Database Manager: ${(e as Error).message}`);
        return undefined;
      }
    }),
    { dispose: () => LogPanel.active?.dispose() },
  ];
}
