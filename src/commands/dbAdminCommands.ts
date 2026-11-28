import * as fs from 'node:fs';
import * as vscode from 'vscode';
import type { ProjectSession, SessionManager } from '../backend/sessionManager';
import { projectManagerFile, workspaceRoot } from '../config/extraConnections';
import { WorkspaceDatabaseConfig, parseWorkspaceDatabases } from '../config/workspaceDatabases';
import { ServerDatabase, ServerState, holderState, isServerConnection, serverDatabase, startArgs, stopArgs } from '../dbadmin/dbServer';
import { runOpenEdgeTool, startDetached } from '../dbadmin/openedgeProcess';
import type { SchemaNode, SchemaTreeProvider } from '../schema/schemaTree';
import type { Logger } from '../util/logger';
import { pickSession } from '../util/pick';
import { requireTrust } from '../util/trust';

interface DbArg {
  sessionId?: string;
  db?: string;
  /** false: no confirmation before stopping (tests / automation) */
  confirm?: boolean;
}

interface Target {
  session: ProjectSession;
  db: string;
}

/** ms between two `proutil -C holder` checks while a server starts or stops, and how long to wait */
const POLL_MS = 500;
const WAIT_MS = 60_000;

function workspaceDatabases(): { list: WorkspaceDatabaseConfig[]; root?: string } {
  const root = workspaceRoot();
  if (!root) return { list: [] };
  const file = projectManagerFile(root);
  try {
    return { list: fs.existsSync(file) ? parseWorkspaceDatabases(fs.readFileSync(file, 'utf8')) : [], root };
  } catch {
    return { list: [], root };
  }
}

/** The server of a database of a project (throws when it cannot be started / stopped from here) */
export function serverOf(session: ProjectSession, db: string): ServerDatabase {
  const d = session.database(db);
  if (!d || !session.project) throw new Error(`unknown database ${db}`);
  const ws = workspaceDatabases();
  return serverDatabase({
    platform: process.platform,
    name: d.name,
    connect: d.connect,
    rootDir: session.project.rootDir,
    physicalName: d.status?.physicalName,
    workspaceDatabases: ws.list,
    workspaceRoot: ws.root,
    exists: (f) => fs.existsSync(f),
  });
}

const sameFile = (a: string, b: string) => (process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b);

export function registerDbAdminCommands(sessions: SessionManager, tree: SchemaTreeProvider, logger: Logger): vscode.Disposable[] {
  const target = async (arg?: SchemaNode | DbArg): Promise<Target | undefined> => {
    const node = arg as SchemaNode | undefined;
    if (node && 'kind' in node && node.kind === 'db') return { session: node.session, db: node.db.name };
    const a = arg as DbArg | undefined;
    const session = await pickSession(sessions, a?.sessionId);
    if (!session) return undefined;
    let db = a?.db;
    if (!db) {
      const dbs = session.databases().filter((d) => isServerConnection(d.connect));
      db = dbs.length === 1 ? dbs[0].name : await vscode.window.showQuickPick(dbs.map((d) => d.name), { placeHolder: 'Database server' });
    }
    return db ? { session, db } : undefined;
  };

  const dlcOf = (t: Target): string => {
    const dlc = t.session.dlc;
    if (!dlc) throw new Error(`No OpenEdge runtime for ${t.session.label} (abl.configuration.runtimes)`);
    return dlc;
  };

  const state = async (dlc: string, server: ServerDatabase): Promise<ServerState> => {
    const r = await runOpenEdgeTool(dlc, '_proutil', [server.dbPath, '-C', 'holder'], { timeoutMs: 20_000 });
    return holderState(r.code);
  };

  const waitFor = async (dlc: string, server: ServerDatabase, wanted: ServerState): Promise<boolean> => {
    for (const end = Date.now() + WAIT_MS; Date.now() < end; ) {
      if ((await state(dlc, server)) === wanted) return true;
      await new Promise((r) => setTimeout(r, POLL_MS));
    }
    return false;
  };

  /** Every database of every project that is served by this server (a database shared by several projects) */
  const usersOf = (server: ServerDatabase): Target[] => {
    const out: Target[] = [];
    for (const s of sessions.list()) {
      for (const d of s.databases()) {
        if (!isServerConnection(d.connect)) continue;
        try {
          if (sameFile(serverOf(s, d.name).dbPath, server.dbPath)) out.push({ session: s, db: d.name });
        } catch {
          /* not on this machine */
        }
      }
    }
    return out;
  };

  const start = async (arg?: SchemaNode | DbArg): Promise<ServerState | undefined> => {
    const t = await target(arg);
    if (!t) return undefined;
    requireTrust(vscode.workspace.isTrusted, 'start a database server');
    const dlc = dlcOf(t);
    const server = serverOf(t.session, t.db);
    if ((await state(dlc, server)) === 'running') {
      void vscode.window.showInformationMessage(`DataDigger: ${t.db} is already running`);
      return 'running';
    }
    await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: `Starting ${t.db}` }, async () => {
      logger.info(`start ${t.db}: _mprosrv ${startArgs(server).join(' ')}`);
      // the broker keeps running (on Windows _mprosrv is the broker): started when proutil -C holder says so,
      // failed when _mprosrv ends with an error first
      const broker = startDetached(dlc, '_mprosrv', startArgs(server), t.session.project?.rootDir);
      let failed: number | null | undefined;
      void broker.exit.then((code) => {
        if (code !== 0) failed = code;
      });
      for (const end = Date.now() + WAIT_MS; ; ) {
        if ((await state(dlc, server)) === 'running') break;
        if (failed !== undefined) throw new Error(`${t.db} did not start (exit code ${failed}): see its log (Open Database Log)`);
        if (Date.now() > end) throw new Error(`${t.db} did not start within ${WAIT_MS / 1000}s: see its log (Open Database Log)`);
        await new Promise((r) => setTimeout(r, POLL_MS));
      }
    });
    // the projects that use the database connect again
    for (const u of usersOf(server)) {
      if (u.session.state !== 'ready') continue;
      const st = await u.session.connectDb(u.db).catch((e) => ({ connected: false, error: (e as Error).message }));
      if (!st.connected) logger.warn(`reconnect ${u.db}: ${st.error}`);
    }
    tree.refresh();
    return 'running';
  };

  const stop = async (arg?: SchemaNode | DbArg): Promise<ServerState | undefined> => {
    const t = await target(arg);
    if (!t) return undefined;
    requireTrust(vscode.workspace.isTrusted, 'stop a database server');
    const dlc = dlcOf(t);
    const server = serverOf(t.session, t.db);
    if ((await state(dlc, server)) === 'stopped') {
      void vscode.window.showInformationMessage(`DataDigger: ${t.db} is not running`);
      return 'stopped';
    }
    if ((arg as DbArg | undefined)?.confirm !== false) {
      const ok = await vscode.window.showWarningMessage(
        `Stop the database server of ${t.db}?`,
        { modal: true, detail: `${server.dbPath}\n\nEvery user connected to it is disconnected (proshut -by).` },
        'Stop',
      );
      if (ok !== 'Stop') return undefined;
    }
    await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: `Stopping ${t.db}` }, async () => {
      // DataDigger's own sessions leave first
      for (const u of usersOf(server)) {
        if (u.session.state === 'ready' && u.session.database(u.db)?.status?.connected) await u.session.disconnectDb(u.db).catch(() => undefined);
      }
      logger.info(`stop ${t.db}: _mprshut ${stopArgs(server).join(' ')}`);
      const r = await runOpenEdgeTool(dlc, '_mprshut', stopArgs(server), { cwd: t.session.project?.rootDir, timeoutMs: 120_000 });
      if (r.code !== 0) throw new Error(`${t.db} did not stop (exit code ${r.code}): ${(r.stdout + r.stderr).trim().split(/\r?\n/).slice(-3).join(' ')}`);
      if (!(await waitFor(dlc, server, 'stopped'))) throw new Error(`${t.db} did not stop within ${WAIT_MS / 1000}s`);
    });
    tree.refresh();
    return 'stopped';
  };

  const status = async (arg?: SchemaNode | DbArg): Promise<ServerState | undefined> => {
    const t = await target(arg);
    if (!t) return undefined;
    // runs _proutil of the configured runtime folder, which workspace settings can choose
    requireTrust(vscode.workspace.isTrusted, 'run OpenEdge utilities');
    const s = await state(dlcOf(t), serverOf(t.session, t.db));
    if (!(arg && !('kind' in arg) && (arg as DbArg).sessionId)) void vscode.window.showInformationMessage(`DataDigger: the server of ${t.db} is ${s}`);
    return s;
  };

  const wrap =
    <R>(fn: (arg?: SchemaNode | DbArg) => Promise<R>) =>
    async (arg?: SchemaNode | DbArg): Promise<R | undefined> => {
      try {
        return await fn(arg);
      } catch (e) {
        logger.error(e as Error);
        void vscode.window.showErrorMessage(`DataDigger: ${(e as Error).message}`);
        return undefined;
      }
    };

  return [
    vscode.commands.registerCommand('datadigger.startDatabase', wrap(start)),
    vscode.commands.registerCommand('datadigger.stopDatabase', wrap(stop)),
    vscode.commands.registerCommand('datadigger.databaseServerStatus', wrap(status)),
  ];
}
