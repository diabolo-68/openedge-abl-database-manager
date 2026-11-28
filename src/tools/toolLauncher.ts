/**
 * Which OpenEdge tool executable to start, and how: the GUI version (prowin) only when the extension runs locally on
 * Windows; the character version (_progres in a VS Code terminal) on Linux and whenever the extension runs remotely
 * (dev container, WSL, SSH, Codespaces) — always with the OpenEdge of the side where the extension runs.
 * Pure module (unit tested).
 */
import * as path from 'node:path';

export type ToolId = 'dictionary' | 'administration' | 'editor';
export type ToolMode = 'auto' | 'gui' | 'terminal';

export const TOOLS: Record<ToolId, { procedure: string; title: string }> = {
  dictionary: { procedure: '_dict.p', title: 'Data Dictionary' },
  administration: { procedure: '_admin.p', title: 'Data Administration' },
  editor: { procedure: '_edit.p', title: 'Procedure Editor' },
};

export interface ToolEnvironment {
  platform: NodeJS.Platform;
  /** vscode.env.remoteName: undefined locally, 'dev-container', 'wsl', 'ssh-remote', 'codespaces', … */
  remoteName?: string;
  dlc: string;
  mode: ToolMode;
  exists(file: string): boolean;
}

export interface ToolPlan {
  ui: 'gui' | 'terminal';
  executable: string;
  args: string[];
  /** human readable reason, shown in the log */
  reason: string;
}

const REMOTE_LABEL: Record<string, string> = {
  'dev-container': 'dev container',
  'attached-container': 'container',
  wsl: 'WSL',
  'ssh-remote': 'SSH remote',
  codespaces: 'Codespaces',
  tunnel: 'tunnel',
};

function bin(env: ToolEnvironment, name: string): string {
  const p = env.platform === 'win32' ? path.win32 : path.posix;
  return p.join(env.dlc, 'bin', name);
}

export function guiExecutable(env: ToolEnvironment): string | undefined {
  if (env.platform !== 'win32') return undefined;
  return ['prowin.exe', 'prowin32.exe'].map((n) => bin(env, n)).find((f) => env.exists(f));
}

export function terminalExecutable(env: ToolEnvironment): string {
  return bin(env, env.platform === 'win32' ? '_progres.exe' : '_progres');
}

export interface ToolLaunchOptions {
  /** ddTool.p */
  launcher: string;
  paramFile: string;
  charset?: string;
  /** code page of the chosen database (fallback for the character tools) */
  databaseCodepage?: string;
  extraParameters?: string[];
}

export function planTool(env: ToolEnvironment, o: ToolLaunchOptions): ToolPlan {
  const where = env.remoteName ? (REMOTE_LABEL[env.remoteName] ?? env.remoteName) : env.platform === 'win32' ? 'local Windows' : `local ${env.platform}`;
  const gui = guiExecutable(env);
  let ui: ToolPlan['ui'];
  let reason: string;
  if (env.mode === 'gui') {
    if (!gui) throw new Error(`The GUI tools need prowin.exe, which ${env.platform === 'win32' ? `is not in ${env.dlc}\\bin` : 'only exists on Windows'}`);
    ui = 'gui';
    reason = 'GUI forced by datadigger.tools.mode';
  } else if (env.mode === 'terminal') {
    ui = 'terminal';
    reason = 'character version forced by datadigger.tools.mode';
  } else if (!env.remoteName && gui) {
    ui = 'gui';
    reason = `${where}: GUI version (prowin)`;
  } else {
    ui = 'terminal';
    reason = env.remoteName
      ? `${where}: character version from the OpenEdge of the ${where} (${env.dlc})`
      : `${where}: character version (there is no GUI version on ${env.platform})`;
  }
  // Code page. The interactive character client cannot run with UTF-8 unless it is the double-byte enabled client
  // (error 3624 "Character set utf-8 requires DBE PROGRESS"), and recent installations set -cpinternal UTF-8 in
  // startup.pf: the character tools therefore always get a single-byte code page — the project's charset, else the
  // database's, else iso8859-1. The GUI client gets the project's charset when one is set.
  const extra = o.extraParameters ?? [];
  const args = ['-p', o.launcher, '-param', o.paramFile];
  const isUtf8 = (c?: string) => !!c && /^utf-?8$/i.test(c);
  let cp: string | undefined;
  if (ui === 'gui') cp = o.charset?.toLowerCase();
  else {
    cp = [o.charset, o.databaseCodepage].find((c) => c && !isUtf8(c))?.toLowerCase() ?? 'iso8859-1';
    if (isUtf8(o.charset) || (!o.charset && isUtf8(o.databaseCodepage))) reason += ` (code page ${cp}: the character client needs DBE for UTF-8)`;
  }
  if (cp && !extra.includes('-cpinternal')) args.push('-cpinternal', cp);
  if (cp && ui === 'terminal' && !extra.includes('-cpstream')) args.push('-cpstream', cp);
  return { ui, executable: ui === 'gui' ? gui! : terminalExecutable(env), args: [...args, ...extra], reason };
}

/** Connections used by the tool: read-only when DataDigger is read-only */
export function toolConnections<T extends { connect: string }>(dbs: T[], forceReadOnly: boolean): T[] {
  return dbs.map((d) => (forceReadOnly && !/(^|\s)-RO(\s|$)/i.test(d.connect) ? { ...d, connect: `${d.connect} -RO` } : d));
}

export function isSingleUser(connect: string): boolean {
  return /(^|\s)-1(\s|$)/.test(connect);
}
