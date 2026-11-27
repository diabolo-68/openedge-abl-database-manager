import * as path from 'node:path';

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
