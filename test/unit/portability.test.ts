/**
 * Linux / Unix compatibility of the sources. The OpenEdge suites only run where OpenEdge is installed, so the rules
 * that make the extension and its ABL backend work on Linux (dev containers, WSL, SSH) are checked here, on any OS.
 */
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as jsonc from 'jsonc-parser';
import { describe, expect, it } from 'vitest';
import { MAX_TEMP_DIR_LENGTH, backendTempDir, progresExecutable } from '../../src/backend/commandLine';
import { platformPath, resolveConfigPath, resolvePropath, splitPropath } from '../../src/config/projectConfig';
import { resolveProjectManagerFile, workspaceDbConnect } from '../../src/config/workspaceDatabases';
import { databaseKey } from '../../src/schema/dbGroups';
import { inTerminal } from '../../src/tools/toolLauncher';
import { repoRoot } from '../support/oe';

const ablFiles = (dir: string): string[] =>
  fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const f = path.join(dir, e.name);
    return e.isDirectory() ? ablFiles(f) : /\.(p|i|cls|w)$/i.test(e.name) ? [f] : [];
  });

/** Removes ABL comments (nested) and keeps strings, so only code and string literals are checked */
function stripComments(src: string): string {
  let out = '';
  let depth = 0;
  for (let i = 0; i < src.length; i++) {
    if (src.startsWith('/*', i)) {
      depth++;
      i++;
    } else if (depth && src.startsWith('*/', i)) {
      depth--;
      i++;
    } else if (!depth) {
      if (src.startsWith('//', i)) {
        while (i < src.length && src[i] !== '\n') i++;
        out += '\n';
      } else out += src[i];
    }
  }
  return out;
}

describe('ABL sources', () => {
  const files = [...ablFiles(path.join(repoRoot, 'abl')), ...ablFiles(path.join(repoRoot, 'test', 'abl'))];

  it('are found', () => {
    expect(files.length).toBeGreaterThan(8);
  });

  it('escape every backslash with ~ (on Unix a lone \\ escapes the next character)', () => {
    const bad: string[] = [];
    for (const f of files) {
      stripComments(fs.readFileSync(f, 'utf8'))
        .split('\n')
        .forEach((line, i) => {
          // a backslash must follow a tilde ("~\" is a backslash on every platform)
          if (/(^|[^~])\\/.test(line)) bad.push(`${path.relative(repoRoot, f)}:${i + 1}: ${line.trim()}`);
        });
    }
    expect(bad).toEqual([]);
  });

  it('refer to their includes and libraries with the exact file name (case-sensitive file systems)', () => {
    const missing: string[] = [];
    for (const f of files) {
      const src = stripComments(fs.readFileSync(f, 'utf8'));
      for (const m of src.matchAll(/\{(dd\/[\w.]+\.i)/g)) {
        if (!fs.readdirSync(path.join(repoRoot, 'abl', 'dd')).includes(path.basename(m[1]))) missing.push(`${path.relative(repoRoot, f)}: ${m[1]}`);
      }
    }
    expect(missing).toEqual([]);
    // libraries are run as dd/<name>.p from the list in ddServer.p
    const server = fs.readFileSync(path.join(repoRoot, 'abl', 'ddServer.p'), 'utf8');
    const libs = /"(session,schema[\w,]*)"/.exec(server)?.[1].split(',') ?? [];
    expect(libs.length).toBeGreaterThan(3);
    for (const l of libs) expect(fs.readdirSync(path.join(repoRoot, 'abl', 'dd'))).toContain(`${l}.p`);
  });
});

describe('platform helpers on Linux', () => {
  it('start _progres without .exe', () => {
    expect(progresExecutable('/usr/dlc', 'linux')).toMatch(/[\\/]usr[\\/]dlc[\\/]bin[\\/]_progres$/);
    expect(progresExecutable('C:\\dlc', 'win32')).toMatch(/_progres\.exe$/);
  });

  it('run the character programs with a TERM that protermcap knows', () => {
    expect(inTerminal('linux', '/usr/dlc/bin/_progres', ['-p', 'x.p'])).toEqual({ executable: '/usr/bin/env', args: ['TERM=xterm', '/usr/dlc/bin/_progres', '-p', 'x.p'] });
    expect(inTerminal('darwin', '/dlc/bin/promon', ['db'], 'vt100').args[0]).toBe('TERM=vt100');
    expect(inTerminal('win32', 'C:\\dlc\\bin\\_progres.exe', ['-p', 'x.p'])).toEqual({ executable: 'C:\\dlc\\bin\\_progres.exe', args: ['-p', 'x.p'] });
  });

  it('read paths written on Windows in project files', () => {
    expect(platformPath('src\\abl', 'linux')).toBe('src/abl');
    expect(platformPath('src\\abl', 'win32')).toBe('src\\abl');
    expect(resolveConfigPath('/work/p', 'src\\abl', 'linux')).toBe('/work/p/src/abl');
    expect(resolveConfigPath('/work/p', '/usr/dlc/tty', 'linux')).toBe('/usr/dlc/tty');
    expect(resolveConfigPath('C:\\p', 'src/abl', 'win32')).toBe('C:\\p\\src\\abl');
  });

  it('resolve the propath with ${DLC} and relative entries', () => {
    const project = { rootDir: '/work/p' } as Parameters<typeof resolvePropath>[0];
    const profile = { buildPath: ['src\\main', '${DLC}/tty', '/libs/x.pl'] } as unknown as Parameters<typeof resolvePropath>[1];
    expect(resolvePropath(project, profile, '/usr/dlc', 'linux')).toEqual(['/work/p/src/main', '/usr/dlc/tty', '/libs/x.pl']);
  });

  it('split a propath like the ABL extension reports it', () => {
    expect(splitPropath('/work/p/src,/usr/dlc/tty:/usr/dlc/tty/adecomm.pl', 'linux')).toEqual(['/work/p/src', '/usr/dlc/tty', '/usr/dlc/tty/adecomm.pl']);
    expect(splitPropath('C:\\p\\src,C:\\dlc\\gui;C:\\dlc\\gui\\adecomm.pl', 'win32')).toEqual(['C:\\p\\src', 'C:\\dlc\\gui', 'C:\\dlc\\gui\\adecomm.pl']);
  });

  it("build the Project Manager's connections and find its file", () => {
    expect(workspaceDbConnect({ name: 'fw', path: 'db\\fw', server: 'localhost', port: '20000' }, '/ws', 'linux')).toBe('-db /ws/db/fw -H localhost -S 20000');
    expect(resolveProjectManagerFile(undefined, '/ws', 'linux')).toBe('/ws/.vscode/openedge-workspace-databases.json');
    expect(resolveProjectManagerFile('/etc/oe/dbs.json', '/ws', 'linux')).toBe('/etc/oe/dbs.json');
    expect(resolveProjectManagerFile('/conf/dbs.json', 'C:\\ws', 'win32')).toBe('C:\\ws\\conf\\dbs.json');
    expect(resolveProjectManagerFile('D:\\conf\\dbs.json', 'C:\\ws', 'win32')).toBe('D:\\conf\\dbs.json');
  });

  it('keep file names case-sensitive when grouping databases', () => {
    expect(databaseKey('-db /db/Sports', '/p', 'linux')).not.toBe(databaseKey('-db /db/sports', '/p', 'linux'));
    expect(databaseKey('-db C:\\db\\Sports', 'C:\\p', 'win32')).toBe(databaseKey('-db c:/db/sports', 'C:\\p', 'win32'));
  });
});

describe('build and development scripts', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8')) as { scripts: Record<string, string> };

  it('use no Windows-only commands in npm scripts', () => {
    for (const [name, cmd] of Object.entries(pkg.scripts)) {
      expect(cmd, name).not.toMatch(/\.(cmd|bat|exe|ps1)\b|\b(copy|del|rmdir|xcopy|set \w+=)\b|powershell/i);
    }
  });

  it('give every VS Code task a command that runs outside Windows', () => {
    const tasks = jsonc.parse(fs.readFileSync(path.join(repoRoot, '.vscode', 'tasks.json'), 'utf8')) as { tasks: { label: string; command?: string }[] };
    for (const t of tasks.tasks) if (t.command) expect(t.command, t.label).not.toMatch(/\.(cmd|bat|exe|ps1)\b/i);
  });

  it('keep shell scripts executable and with LF line endings', () => {
    const files = execFileSync('git', ['ls-files', '-s', '--', '*.sh'], { cwd: repoRoot, encoding: 'utf8' }).trim().split('\n').filter(Boolean);
    expect(files.length).toBeGreaterThan(0);
    for (const line of files) {
      const [mode, , , file] = line.split(/\s+/);
      expect(mode, file).toBe('100755');
      const blob = execFileSync('git', ['show', `:${file}`], { cwd: repoRoot, encoding: 'utf8' });
      expect(blob.includes('\r\n'), `${file} has CRLF`).toBe(false);
    }
  });

  it('store the ABL sources with LF line endings in the repository', () => {
    const attrs = fs.readFileSync(path.join(repoRoot, '.gitattributes'), 'utf8');
    expect(attrs).toMatch(/\*\.p\s+text eol=lf/);
    expect(attrs).toMatch(/\*\.sh\s+text eol=lf/);
  });
});

describe('backend temp folder (-T)', () => {
  const win = path.win32;
  const systemTemp = win.join('C:', 'Users', 'u', 'AppData', 'Local', 'Temp');

  it('stays in the work folder when its path is short', () => {
    const work = win.join('C:', 'work', 'backend', 'abc');
    expect(backendTempDir(work, systemTemp, win)).toBe(win.join(work, 'tmp'));
    expect(backendTempDir('/home/u/.vscode-server/data/backend/abc', '/tmp', path.posix)).toBe('/home/u/.vscode-server/data/backend/abc/tmp');
  });

  it('moves to a short, stable folder of the system temp directory when the work folder is deep', () => {
    // VS Code's workspace storage of a test or a deep profile: the compiler crashed on the temp programs there
    const deep = win.join('D:', 'projects', 'customer', 'test', '.work', 'e2e', 'user-data', 'User', 'workspaceStorage', '453ec3046d5db139b42f7e8c92e4ee44', 'diabolo-68.openedge-abl-database-manager', 'backend', '646575ab7b58');
    const t = backendTempDir(deep, systemTemp, win);
    expect(win.dirname(t)).toBe(win.join(systemTemp, 'abldbm'));
    expect(win.basename(t)).toMatch(/^[0-9a-f]{10}$/);
    expect(t.length).toBeLessThanOrEqual(MAX_TEMP_DIR_LENGTH);
    expect(backendTempDir(deep, systemTemp, win)).toBe(t);
    expect(backendTempDir(deep + '2', systemTemp, win)).not.toBe(t);
  });
});
