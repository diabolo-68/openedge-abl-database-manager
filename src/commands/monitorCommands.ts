import * as vscode from 'vscode';
import type { ProjectSession, SessionManager } from '../backend/sessionManager';
import { MonitorPanel } from '../monitor/monitorPanel';
import { PromonPlan, planPromon } from '../monitor/promon';
import type { SchemaNode, SchemaTreeProvider } from '../schema/schemaTree';
import type { Logger } from '../util/logger';
import { pickSession } from '../util/pick';
import { requireTrust } from '../util/trust';

/** Marketplace id of the OpenEdge ABL - Project Manager */
export const PROJECT_MANAGER_ID = 'diabolo-68.openedge-abl-properties';

interface DbArg {
  sessionId?: string;
  db?: string;
  /** promon: false returns the plan without starting it */
  launch?: boolean;
  file?: string;
}

export class MonitorRegistry implements vscode.Disposable {
  readonly panels = new Map<string, MonitorPanel>();
  dispose(): void {
    for (const p of this.panels.values()) p.dispose();
  }
}

export function registerMonitorCommands(
  sessions: SessionManager,
  tree: SchemaTreeProvider,
  monitors: MonitorRegistry,
  extensionUri: vscode.Uri,
  logger: Logger,
): vscode.Disposable[] {
  const target = async (arg?: SchemaNode | DbArg): Promise<{ session: ProjectSession; db: string } | undefined> => {
    const node = arg as SchemaNode | undefined;
    if (node && 'kind' in node && node.kind === 'db') return { session: node.session, db: node.db.name };
    const a = arg as DbArg | undefined;
    const session = await pickSession(sessions, a?.sessionId);
    if (!session) return undefined;
    await session.ensureStarted();
    let db = a?.db;
    if (!db) {
      const dbs = session.databases();
      db = dbs.length === 1 ? dbs[0].name : (await vscode.window.showQuickPick(dbs.map((d) => d.name), { placeHolder: 'Database' }));
    }
    return db ? { session, db } : undefined;
  };

  const wrap =
    <A, R>(fn: (arg?: A) => Promise<R>) =>
    async (arg?: A): Promise<R | undefined> => {
      try {
        return await fn(arg);
      } catch (e) {
        void vscode.window.showErrorMessage(`ABL Database Manager: ${(e as Error).message}`);
        return undefined;
      }
    };

  const updateContext = () => void vscode.commands.executeCommand('setContext', 'ablDbManager.projectManager', !!vscode.extensions.getExtension(PROJECT_MANAGER_ID));
  updateContext();

  return [
    vscode.extensions.onDidChange(updateContext),
    vscode.commands.registerCommand(
      'ablDbManager.monitorDatabase',
      wrap(async (arg?: SchemaNode | DbArg) => {
        const t = await target(arg);
        if (!t) return undefined;
        await t.session.ensureStarted();
        const key = MonitorPanel.key(t.session.id, t.db);
        const existing = monitors.panels.get(key);
        if (existing) {
          existing.reveal();
          return existing;
        }
        // setMonitorWarnings fires a session change (and so a tree refresh) only when the warnings change
        const panel = new MonitorPanel(t.session, t.db, extensionUri, logger, (db, w) => t.session.setMonitorWarnings(db, w));
        monitors.panels.set(key, panel);
        panel.onDidDispose(() => monitors.panels.delete(key));
        return panel;
      }),
    ),
    vscode.commands.registerCommand(
      'ablDbManager.exportMonitorCsv',
      wrap(async (arg?: DbArg) => {
        const panel = arg?.sessionId && arg.db ? monitors.panels.get(MonitorPanel.key(arg.sessionId, arg.db)) : [...monitors.panels.values()].find((p) => p.panel.active);
        if (!panel) throw new Error('Open the database monitor first');
        return panel.exportCsv(arg?.file);
      }),
    ),
    vscode.commands.registerCommand(
      'ablDbManager.openPromon',
      wrap(async (arg?: SchemaNode | DbArg): Promise<{ plan: PromonPlan; terminal?: vscode.Terminal } | undefined> => {
        requireTrust(vscode.workspace.isTrusted, 'start PROMON');
        const t = await target(arg);
        if (!t) return undefined;
        const dlc = t.session.dlc;
        const conn = t.session.database(t.db);
        if (!dlc || !conn || !t.session.project) throw new Error('No OpenEdge runtime / connection for this database');
        const plan = planPromon({
          platform: process.platform,
          dlc,
          connect: conn.connect,
          rootDir: t.session.project.rootDir,
          physicalName: conn.status?.physicalName,
          term: vscode.workspace.getConfiguration('ablDbManager').get<string>('tools.terminalType', 'xterm'),
        });
        logger.info(`PROMON ${t.db}: ${plan.executable} ${plan.args.join(' ')}`);
        if ((arg as DbArg | undefined)?.launch === false) return { plan };
        const terminal = vscode.window.createTerminal({
          name: `PROMON · ${t.db}`,
          shellPath: plan.executable,
          shellArgs: plan.args,
          cwd: plan.cwd,
          env: { DLC: dlc, TERM: process.env.TERM || 'xterm' },
          iconPath: new vscode.ThemeIcon('pulse'),
        });
        terminal.show();
        return { plan, terminal };
      }),
    ),
    vscode.commands.registerCommand('ablDbManager.projectManagerActions', () => vscode.commands.executeCommand('openedge-abl-properties.databaseActions')),
  ];
}
