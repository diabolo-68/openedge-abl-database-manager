import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';

/** Locates an OpenEdge installation for the tests: $DLC, then common install folders. */
export function findDlc(): string | undefined {
  const candidates = [
    process.env.DLC,
    'C:/Progress/OpenEdge128',
    'C:/Progress/OpenEdge',
    '/usr/dlc',
    '/psc/dlc',
  ].filter((c): c is string => !!c);
  return candidates.find((c) => fs.existsSync(path.join(c, 'progress.cfg')));
}

export function progresExe(dlc: string): string {
  return path.join(dlc, 'bin', process.platform === 'win32' ? '_progres.exe' : '_progres');
}

/** Creates (or recreates) a copy of sports2020 in `dir`, returns the .db path without extension. */
export function createTestDb(dlc: string, dir: string, name = 's2k'): string {
  fs.mkdirSync(dir, { recursive: true });
  for (const f of fs.readdirSync(dir)) {
    if (f.startsWith(name + '.') || f.startsWith(name + '_')) fs.rmSync(path.join(dir, f), { force: true });
  }
  const prodb = path.join(dlc, 'bin', process.platform === 'win32' ? 'prodb.exe' : 'prodb');
  execFileSync(prodb, [name, 'sports2020'], { cwd: dir, env: { ...process.env, DLC: dlc }, stdio: 'pipe' });
  return path.join(dir, name);
}

function findRepoRoot(start: string): string {
  let dir = start;
  while (!fs.existsSync(path.join(dir, 'package.json')) || dir.endsWith(path.join('out'))) {
    const parent = path.dirname(dir);
    if (parent === dir) return start;
    dir = parent;
  }
  return dir;
}

export const repoRoot = findRepoRoot(__dirname);
export const workDir = path.join(repoRoot, 'test', '.work');
