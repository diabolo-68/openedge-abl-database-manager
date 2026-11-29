import * as vscode from 'vscode';
import type { CredentialStore } from '../backend/credentials';
import type { DatabaseStatus } from '../backend/backendClient';
import type { ProjectSession, SessionManager } from '../backend/sessionManager';
import { configuredRuntimes } from '../config/ablExtension';
import { logicalNameFromConnect } from '../config/projectConfig';
import { QuickConnection } from '../config/workspaceDatabases';
import type { SchemaNode, SchemaTreeProvider } from '../schema/schemaTree';
import type { Logger } from '../util/logger';

interface DbArg {
  sessionId?: string;
  db?: string;
  user?: string;
  password?: string;
}

interface QuickArg {
  name?: string;
  connect?: string;
  oeversion?: string;
  /** settings target: 'global' (default) or 'workspace' */
  target?: 'global' | 'workspace';
}

export function registerConnectionCommands(sessions: SessionManager, tree: SchemaTreeProvider, credentials: CredentialStore, logger: Logger): vscode.Disposable[] {
  const target = (arg?: SchemaNode | DbArg): { session: ProjectSession; db: string } | undefined => {
    const node = arg as SchemaNode | undefined;
    if (node && 'kind' in node && node.kind === 'db') return { session: node.session, db: node.db.name };
    const a = arg as DbArg | undefined;
    const session = a?.sessionId ? sessions.get(a.sessionId) : undefined;
    return session && a?.db ? { session, db: a.db } : undefined;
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

  const quickList = () => vscode.workspace.getConfiguration('ablDbManager').get<QuickConnection[]>('connections', []);

  return [
    vscode.commands.registerCommand(
      'ablDbManager.setCredentials',
      wrap(async (arg?: SchemaNode | DbArg): Promise<DatabaseStatus | undefined> => {
        const t = target(arg);
        if (!t) throw new Error('Select a database in the ABL Database Manager tree');
        const a = (arg && !('kind' in arg) ? arg : {}) as DbArg;
        const existing = await credentials.get(t.session.credentialKey(t.db));
        const user = a.user ?? (await vscode.window.showInputBox({ title: `User ID for ${t.db}`, value: existing?.user ?? '', ignoreFocusOut: true }));
        if (user === undefined) return undefined;
        const password = a.password ?? (await vscode.window.showInputBox({ title: `Password of ${user} for ${t.db}`, password: true, ignoreFocusOut: true }));
        if (password === undefined) return undefined;
        await credentials.set(t.session.credentialKey(t.db), { user, password });
        logger.info(`credentials stored for ${t.db} (user ${user})`);
        await t.session.ensureStarted();
        if (t.session.database(t.db)?.status?.connected) await t.session.disconnectDb(t.db);
        const st = await t.session.connectDb(t.db);
        tree.refresh();
        if (!st.connected) void vscode.window.showErrorMessage(`ABL Database Manager: ${t.db}: ${st.error}`);
        return st;
      }),
    ),
    vscode.commands.registerCommand(
      'ablDbManager.forgetCredentials',
      wrap(async (arg?: SchemaNode | DbArg) => {
        const t = target(arg);
        if (!t) throw new Error('Select a database in the ABL Database Manager tree');
        await credentials.forget(t.session.credentialKey(t.db));
        tree.refresh();
        return true;
      }),
    ),
    vscode.commands.registerCommand(
      'ablDbManager.quickConnect',
      wrap(async (arg?: QuickArg): Promise<QuickConnection | undefined> => {
        const connect =
          arg?.connect ??
          (await vscode.window.showInputBox({
            title: 'Quick connect: ABL connection parameters',
            prompt: 'e.g. -db C:/db/sports -1   or   -db sports -H dbserver -S 20000 (no password here: use Set User ID and Password…)',
            ignoreFocusOut: true,
            validateInput: (v) => (/(^|\s)-(db|pf)\s+\S/.test(v) ? (/(^|\s)-P\s/.test(v) ? 'Do not put the password here' : undefined) : 'At least -db <database>'),
          }));
        if (!connect) return undefined;
        const name = arg?.name ?? (await vscode.window.showInputBox({ title: 'Logical name', value: logicalNameFromConnect(connect) ?? '', ignoreFocusOut: true }));
        if (!name) return undefined;
        let oeversion = arg?.oeversion;
        const { runtimes } = configuredRuntimes();
        if (oeversion === undefined && runtimes.length > 1) {
          const pick = await vscode.window.showQuickPick(['(default runtime)', ...runtimes.map((r) => r.name)], { placeHolder: 'OpenEdge runtime' });
          if (!pick) return undefined;
          oeversion = pick.startsWith('(') ? undefined : pick;
        }
        const q: QuickConnection = { name, connect, ...(oeversion ? { oeversion } : {}) };
        const list = [...quickList().filter((x) => x.name !== name), q];
        await vscode.workspace
          .getConfiguration('ablDbManager')
          .update('connections', list, arg?.target === 'workspace' ? vscode.ConfigurationTarget.Workspace : vscode.ConfigurationTarget.Global);
        return q;
      }),
    ),
    vscode.commands.registerCommand(
      'ablDbManager.removeQuickConnection',
      wrap(async (arg?: SchemaNode | { name: string; target?: 'global' | 'workspace' }) => {
        const name = arg && 'kind' in arg ? (arg.kind === 'db' ? arg.db.name : undefined) : arg?.name;
        if (!name) return undefined;
        const cfg = vscode.workspace.getConfiguration('ablDbManager');
        const inspect = cfg.inspect<QuickConnection[]>('connections');
        for (const [value, t] of [
          [inspect?.workspaceValue, vscode.ConfigurationTarget.Workspace],
          [inspect?.globalValue, vscode.ConfigurationTarget.Global],
        ] as const) {
          if (value?.some((x) => x.name === name)) await cfg.update('connections', value.filter((x) => x.name !== name), t);
        }
        return name;
      }),
    ),
    vscode.commands.registerCommand(
      'ablDbManager.checkConnections',
      wrap(async (arg?: { onlyStarted?: boolean }) => {
        // reconnect the databases that are not connected (not the ones released to a tool)
        const results: { db: string; connected: boolean; error?: string }[] = [];
        for (const s of sessions.list()) {
          if (s.state === 'configError' || s.state === 'noRuntime') continue;
          if (arg?.onlyStarted && s.state !== 'ready') continue;
          await s.ensureStarted().catch(() => undefined);
          for (const d of s.databases()) {
            if (d.status?.connected || s.releasedFor(d.name)) continue;
            const st = await s.connectDb(d.name).catch((e) => ({ connected: false, error: (e as Error).message }) as DatabaseStatus);
            results.push({ db: d.name, connected: st.connected, error: st.error });
          }
        }
        tree.refresh();
        return results;
      }),
    ),
  ];
}
