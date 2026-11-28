/**
 * Runs OpenEdge utilities of $DLC/bin (_mprosrv, _mprshut, _proutil) without a shell, with an argument array.
 * Ported from the OpenEdge ABL - Project Manager (same author, MIT).
 */
import { spawn } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';

export interface ProcessResult {
  readonly code: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

export interface RunOptions {
  cwd?: string;
  /** text written to stdin before it is closed (answers prompts) */
  input?: string;
  timeoutMs?: number;
  onOutput?: (text: string) => void;
}

/** $DLC/bin/<name>, with .exe on Windows */
export function openEdgeExecutable(dlc: string, name: string, platform: NodeJS.Platform = process.platform): string {
  const P = platform === 'win32' ? path.win32 : path.posix;
  return P.join(dlc, 'bin', platform === 'win32' ? `${name}.exe` : name);
}

/** Environment of the utilities: DLC set, $DLC/bin first on the PATH */
export function openEdgeEnv(dlc: string, base: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): NodeJS.ProcessEnv {
  const P = platform === 'win32' ? path.win32 : path.posix;
  return { ...base, DLC: dlc, PATH: `${P.join(dlc, 'bin')}${platform === 'win32' ? ';' : ':'}${base.PATH ?? ''}` };
}

/**
 * Runs a utility and collects its output. Rejects when it cannot start or times out; a non-zero exit code is part of
 * the result (proutil -C holder answers with its exit code).
 */
export function runOpenEdgeTool(dlc: string, name: string, args: readonly string[], options: RunOptions = {}): Promise<ProcessResult> {
  const exe = openEdgeExecutable(dlc, name);
  if (!fs.existsSync(exe)) return Promise.reject(new Error(`${name} not found at ${exe}`));
  return new Promise((resolve, reject) => {
    const child = spawn(exe, [...args], { cwd: options.cwd, env: openEdgeEnv(dlc), stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    let stdout = '';
    let stderr = '';
    let settled = false;
    const finish = (action: () => void) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      action();
    };
    const timer = options.timeoutMs
      ? setTimeout(() => {
          child.kill();
          finish(() => reject(new Error(`${name} did not answer within ${Math.round(options.timeoutMs! / 1000)}s`)));
        }, options.timeoutMs)
      : undefined;
    child.stdout?.on('data', (d: Buffer) => {
      stdout += d.toString();
      options.onOutput?.(d.toString());
    });
    child.stderr?.on('data', (d: Buffer) => {
      stderr += d.toString();
      options.onOutput?.(d.toString());
    });
    child.on('error', (e) => finish(() => reject(e)));
    child.on('close', (code) => finish(() => resolve({ code, stdout, stderr })));
    if (options.input) child.stdin?.write(options.input);
    child.stdin?.end();
  });
}

export interface DetachedProcess {
  readonly pid?: number;
  /** exit code, when the process ends (a Windows broker only ends at shutdown) */
  readonly exit: Promise<number | null>;
}

/**
 * Starts a database broker (_mprosrv) independent of VS Code: it keeps running after VS Code closes. On Windows the
 * broker is this process (it ends at shutdown); on Linux / Unix it forks the broker and exits. No pipes: server
 * processes would inherit them. Its messages go to the database .lg.
 */
export function startDetached(dlc: string, name: string, args: readonly string[], cwd?: string): DetachedProcess {
  const exe = openEdgeExecutable(dlc, name);
  if (!fs.existsSync(exe)) throw new Error(`${name} not found at ${exe}`);
  const child = spawn(exe, [...args], { cwd, env: openEdgeEnv(dlc), stdio: 'ignore', detached: true, windowsHide: true });
  const exit = new Promise<number | null>((resolve) => {
    child.on('exit', (code) => resolve(code));
    child.on('error', () => resolve(null));
  });
  child.unref();
  return { pid: child.pid, exit };
}
