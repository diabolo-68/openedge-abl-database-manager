/**
 * Prepares a workspace (fixture project + sports2020 copy + settings) for the e2e tests or for
 * debugging the extension (F5).
 *
 *   node out/test/e2e/prepare.js dev   keeps test/.work/dev if it exists (your data survives restarts)
 *   node out/test/e2e/prepare.js e2e   recreates test/.work/e2e from scratch
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { createTestDb, findDlc, repoRoot } from '../support/oe';

export interface PreparedWorkspace {
  /** workspace folder to open */
  workspace: string;
  /** user data dir for the test instance (e2e only) */
  userDir: string;
  dlc: string;
}

function ablSettings(dlc: string): Record<string, unknown> {
  return {
    'abl.configuration.runtimes': [{ name: '12.8', path: dlc }],
    'abl.configuration.defaultRuntime': '12.8',
  };
}

export function prepare(mode: 'dev' | 'e2e' | 'screens'): PreparedWorkspace {
  const dlc = findDlc();
  if (!dlc) throw new Error('No OpenEdge installation found (set DLC) — the backend needs one');
  const work = path.join(repoRoot, 'test', '.work', mode);
  const ws = path.join(work, 'workspace');
  const userDir = path.join(work, 'user-data');
  const fresh = mode !== 'dev' || !fs.existsSync(path.join(ws, 'db', 's2k.db'));

  if (fresh) {
    try {
      fs.rmSync(work, { recursive: true, force: true });
    } catch {
      // Windows: a process of the previous test instance can keep its log files open for a while. Everything
      // else is removed; VS Code writes the logs of each session into a new folder, so the old ones do not matter.
      fs.rmSync(ws, { recursive: true, force: true });
      for (const f of fs.existsSync(userDir) ? fs.readdirSync(userDir) : []) {
        if (f !== 'logs') fs.rmSync(path.join(userDir, f), { recursive: true, force: true });
      }
    }
    fs.cpSync(path.join(repoRoot, 'test', 'fixtures', 'workspace'), ws, { recursive: true });
    createTestDb(dlc, path.join(ws, 'db'), 's2k');
  } else {
    // keep the database, refresh the fixture sources (hooks, openedge-project.json)
    fs.cpSync(path.join(repoRoot, 'test', 'fixtures', 'workspace'), ws, { recursive: true, force: true });
  }
  // a database left locked by a killed debug session would refuse the next single-user connect
  fs.rmSync(path.join(ws, 'db', 's2k.lk'), { force: true });

  if (mode === 'dev' || mode === 'screens') {
    // workspace settings, so the debug instance works with your normal user profile
    fs.mkdirSync(path.join(ws, '.vscode'), { recursive: true });
    const file = path.join(ws, '.vscode', 'settings.json');
    const current = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {};
    fs.writeFileSync(file, JSON.stringify({ ...current, ...ablSettings(dlc) }, null, 2));
  } 
  if (mode === 'e2e') {
    fs.mkdirSync(path.join(userDir, 'User'), { recursive: true });
    fs.writeFileSync(
      path.join(userDir, 'User', 'settings.json'),
      JSON.stringify(
        {
          ...ablSettings(dlc),
          'workbench.startupEditor': 'none',
          'security.workspace.trust.enabled': false,
          'extensions.autoUpdate': false,
        },
        null,
        2,
      ),
    );
  }
  // environment for "Extension Tests (e2e)" in .vscode/launch.json (envFile)
  if (mode === 'e2e') fs.writeFileSync(path.join(work, 'e2e.env'), `DD_E2E_WORKSPACE=${ws}\nDD_E2E_DLC=${dlc}\n`);
  return { workspace: ws, userDir, dlc };
}

if (require.main === module) {
  const mode = process.argv[2] === 'e2e' ? 'e2e' : 'dev';
  try {
    const p = prepare(mode);
    console.log(`${mode} workspace ready: ${p.workspace} (OpenEdge ${p.dlc})`);
  } catch (e) {
    console.error((e as Error).message);
    process.exit(1);
  }
}
