import { createHash } from 'node:crypto';
import * as path from 'node:path';

/** Longest -T folder kept as it is: the backend compiles programs written there, and on Windows the OpenEdge
 *  compiler crashes (0xC0000409) on a path near 260 characters. VS Code's workspace storage is often deeper. */
export const MAX_TEMP_DIR_LENGTH = 120;

/**
 * The -T folder of a backend: `<workDir>/tmp`, or, when that path is long, a short folder of the system temp
 * directory that is the same for the same work folder (`<tmp>/abldbm/<10 hex>`).
 */
export function backendTempDir(workDir: string, systemTemp: string, pathApi: typeof path = path): string {
  const own = pathApi.join(workDir, 'tmp');
  if (own.length <= MAX_TEMP_DIR_LENGTH) return own;
  const id = createHash('sha1').update(workDir).digest('hex').slice(0, 10);
  return pathApi.join(systemTemp, 'abldbm', id);
}

/** Splits a command line parameter string into arguments, honouring single and double quotes. */
export function splitArgs(text: string | undefined): string[] {
  if (!text) return [];
  const out: string[] = [];
  let cur = '';
  let quote: '"' | "'" | undefined;
  let inArg = false;
  for (const ch of text) {
    if (quote) {
      if (ch === quote) quote = undefined;
      else cur += ch;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
      inArg = true;
    } else if (/\s/.test(ch)) {
      if (inArg) out.push(cur);
      cur = '';
      inArg = false;
    } else {
      cur += ch;
      inArg = true;
    }
  }
  if (inArg) out.push(cur);
  return out;
}

export function progresExecutable(dlc: string, platform: NodeJS.Platform = process.platform): string {
  return path.join(dlc, 'bin', platform === 'win32' ? '_progres.exe' : '_progres');
}

export interface BackendLaunchOptions {
  dlc: string;
  serverProcedure: string;
  paramFile: string;
  logFile: string;
  tempDir: string;
  charset?: string;
  projectExtraParameters?: string;
  userExtraParameters?: string;
}

/** Builds the _progres argument list for the backend session. */
export function buildBackendArgs(o: BackendLaunchOptions): string[] {
  const cp = (o.charset || 'utf-8').toLowerCase();
  const extra = [...splitArgs(o.projectExtraParameters), ...splitArgs(o.userExtraParameters)];
  const args = ['-b', '-p', o.serverProcedure, '-param', o.paramFile, '-clientlog', o.logFile, '-T', o.tempDir];
  // -cpinternal / -cpstream from the project charset unless the user overrides them
  if (!extra.includes('-cpinternal')) args.push('-cpinternal', cp);
  if (!extra.includes('-cpstream')) args.push('-cpstream', cp);
  if (!extra.includes('-logginglevel')) args.push('-logginglevel', '2');
  return [...args, ...extra];
}
