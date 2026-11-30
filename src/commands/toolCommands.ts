import { ChildProcess, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { splitArgs } from '../backend/commandLine';
import type { ProjectSession, SessionManager } from '../backend/sessionManager';
import { activeProfile } from '../config/projectConfig';
import { propathFor } from '../config/ablExtension';
import type { SchemaNode } from '../schema/schemaTree';
import { TOOLS, ToolId, ToolMode, ToolPlan, isSingleUser, planTool, reconnectWhenFree, toolConnections } from '../tools/toolLauncher';
import type { Logger } from '../util/logger';
import { pickSession } from '../util/pick';
import { requireTrust } from '../util/trust';
import { removeFile, writePrivateFile } from '../util/files';

export interface ToolArg {
  sessionId?: string;
  db?: string;
  /** false: only return the plan (tests) */
  launch?: boolean;
  /** false: do not ask before disconnecting single-user databases from the backend */
  confirm?: boolean;
}

export interface ToolLaunch {
  plan: ToolPlan;
  /** databases disconnected from the ABL Database Manager backend while the tool runs */
  released: string[];
  terminal?: vscode.Terminal;
  pid?: number;
  /** resolves when the tool has exited and the databases are reconnected */
  done?: Promise<void>;
}

export function registerToolCommands(sessions: SessionManager, ablDir: string, storage: string, logger: Logger): vscode.Disposable[] {
  const target = async (arg?: SchemaNode | ToolArg): Promise<{ session: ProjectSession; db: string } | undefined> => {
    const node = arg as SchemaNode | undefined;
    if (node && 'kind' in node && node.kind === 'db') return { session: node.session, db: node.db.name };
    if (node && 'kind' in node && (node.kind === 'table' || node.kind === 'sequences')) return { session: node.session, db: node.db };
    const a = arg as ToolArg | undefined;
    const session = await pickSession(sessions, a?.sessionId);
    if (!session) return undefined;
    let db = a?.db;
    if (!db) {
      const dbs = session.databases();
      db = dbs.length === 1 ? dbs[0].name : (await vscode.window.showQuickPick(dbs.map((d) => d.name), { placeHolder: 'Database' }));
    }
    return db ? { session, db } : undefined;
  };

  const open = async (tool: ToolId, arg?: SchemaNode | ToolArg): Promise<ToolLaunch | undefined> => {
    const t = await target(arg);
    if (!t) return undefined;
    const { session, db } = t;
    const project = session.project;
    requireTrust(vscode.workspace.isTrusted, `start the ${TOOLS[tool].title}`);
    if (!project) throw new Error(session.error ?? 'invalid openedge-project.json');
    const profile = activeProfile(project);
    const dlc = session.dlc;
    if (!dlc) throw new Error(`No OpenEdge runtime for oeversion '${profile.oeversion ?? '?'}' (abl.configuration.runtimes)`);
    const opts = arg && !('kind' in arg) ? (arg as ToolArg) : {};
    const cfg = vscode.workspace.getConfiguration('ablDbManager');
    const readOnly = cfg.get<boolean>('readOnly', false);

    fs.mkdirSync(path.join(storage, 'tools'), { recursive: true });
    const paramFile = path.join(storage, 'tools', `tool-${randomBytes(6).toString('hex')}.json`);
    const plan = planTool(
      {
        platform: process.platform,
        remoteName: vscode.env.remoteName,
        dlc,
        mode: cfg.get<ToolMode>('tools.mode', 'auto'),
        exists: (f) => fs.existsSync(f),
        term: cfg.get<string>('tools.terminalType', 'xterm'),
      },
      {
        launcher: path.join(ablDir, 'ddTool.p'),
        paramFile,
        charset: project.charset,
        databaseCodepage: session.database(db)?.status?.codepage,
        extraParameters: splitArgs(profile.extraParameters),
      },
    );
    logger.info(`${TOOLS[tool].title} for ${db}: ${plan.reason} — ${plan.executable} ${plan.args.join(' ')}`);
    if (opts.launch === false) return { plan, released: [] };

    // single-user databases are locked by the ABL Database Manager backend: release them while the tool runs
    const singleUser = session.databases().filter((d) => isSingleUser(d.connect) && d.status?.connected);
    if (singleUser.length && opts.confirm !== false) {
      const ok = await vscode.window.showWarningMessage(
        `${singleUser.map((d) => d.name).join(', ')} ${singleUser.length > 1 ? 'are' : 'is'} opened in single-user mode (-1) by ABL Database Manager.`,
        { modal: true, detail: `ABL Database Manager disconnects ${singleUser.length > 1 ? 'them' : 'it'} while the ${TOOLS[tool].title} runs, and reconnects when the tool is closed.` },
        'Continue',
      );
      if (ok !== 'Continue') return undefined;
    }
    for (const d of singleUser) {
      await session.disconnectDb(d.name);
      session.setReleased(d.name, TOOLS[tool].title);
    }
    const released = singleUser.map((d) => d.name);
    const reconnect = async () => {
      for (const name of released) {
        session.setReleased(name, undefined);
        // the tool's process can still hold a single-user database for a moment after its terminal closed
        await reconnectWhenFree(async () => {
          const st = await session.connectDb(name);
          if (!st.connected && st.error) throw new Error(st.error);
        }).catch((e) => logger.warn(`reconnect ${name}: ${(e as Error).message}`));
      }
    };

    // the parameter file holds the connect strings, with stored passwords: owner-only, and deleted on every path
    // (ddTool.p deletes it once read; the extension deletes it when the tool ends or cannot start)
    writePrivateFile(
      paramFile,
      JSON.stringify({
        tool: TOOLS[tool].procedure,
        dictdb: db,
        propath: await propathFor(project, profile, dlc),
        databases: await Promise.all(
          toolConnections(
            await Promise.all(profile.dbConnections.map(async (d) => ({ ...d, connect: await session.effectiveConnect(d.name) }))),
            readOnly,
          ).map((d) => ({ name: d.name, connect: d.connect, aliases: d.aliases })),
        ),
        procedures: profile.procedures,
      }),
    );
    const env = { ...process.env, DLC: dlc, TERM: process.env.TERM || 'xterm' } as Record<string, string>;

    const finished = () => {
      removeFile(paramFile);
      return reconnect();
    };

    if (plan.ui === 'gui') {
      let child: ChildProcess;
      try {
        child = spawn(plan.executable, plan.args, { cwd: project.rootDir, env, detached: true, stdio: 'ignore', windowsHide: false });
      } catch (e) {
        await finished();
        throw e;
      }
      const done = new Promise<void>((resolve) => {
        let ended = false;
        const end = () => {
          if (ended) return;
          ended = true;
          void finished().finally(resolve);
        };
        child.on('exit', end);
        // e.g. EACCES: without a listener the error event is unhandled and the databases stay released
        child.on('error', (e) => {
          logger.error(`${TOOLS[tool].title}: ${e.message}`);
          void vscode.window.showErrorMessage(`ABL Database Manager: cannot start the ${TOOLS[tool].title}: ${e.message}`);
          end();
        });
      });
      child.unref();
      return { plan, released, pid: child.pid, done };
    }
    let terminal: vscode.Terminal;
    try {
      terminal = vscode.window.createTerminal({
        name: `${TOOLS[tool].title} · ${db}`,
        shellPath: plan.executable,
        shellArgs: plan.args,
        cwd: project.rootDir,
        env,
        iconPath: new vscode.ThemeIcon(tool === 'editor' ? 'edit' : 'book'),
      });
    } catch (e) {
      await finished();
      throw e;
    }
    const done = new Promise<void>((resolve) => {
      const sub = vscode.window.onDidCloseTerminal((closed) => {
        if (closed !== terminal) return;
        sub.dispose();
        void finished().finally(resolve);
      });
    });
    terminal.show();
    return { plan, released, terminal, done };
  };

  const wrap =
    (tool: ToolId) =>
    async (arg?: SchemaNode | ToolArg): Promise<ToolLaunch | undefined> => {
      try {
        return await open(tool, arg);
      } catch (e) {
        void vscode.window.showErrorMessage(`ABL Database Manager: ${(e as Error).message}`);
        logger.error(e as Error);
        return undefined;
      }
    };

  return [
    vscode.commands.registerCommand('ablDbManager.openDataDictionary', wrap('dictionary')),
    vscode.commands.registerCommand('ablDbManager.openDataAdministration', wrap('administration')),
    vscode.commands.registerCommand('ablDbManager.openProcedureEditor', wrap('editor')),
  ];
}
