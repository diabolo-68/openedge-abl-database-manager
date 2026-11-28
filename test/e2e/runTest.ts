import * as fs from 'node:fs';
import * as path from 'node:path';
import { runTests } from '@vscode/test-electron';
import { createTestDb, findDlc, repoRoot } from '../support/oe';

async function main(): Promise<void> {
  const work = path.join(repoRoot, 'test', '.work', 'e2e');
  const dlc = findDlc();
  if (!dlc) throw new Error('No OpenEdge installation found (set DLC) — e2e tests need one');

  // Fresh fixture workspace + database for every run
  fs.rmSync(work, { recursive: true, force: true });
  const ws = path.join(work, 'workspace');
  fs.cpSync(path.join(repoRoot, 'test', 'fixtures', 'workspace'), ws, { recursive: true });
  createTestDb(dlc, path.join(ws, 'db'), 's2k');

  const userDir = path.join(work, 'user-data');
  fs.mkdirSync(path.join(userDir, 'User'), { recursive: true });
  fs.writeFileSync(
    path.join(userDir, 'User', 'settings.json'),
    JSON.stringify(
      {
        'abl.configuration.runtimes': [{ name: '12.8', path: dlc }],
        'abl.configuration.defaultRuntime': '12.8',
        'workbench.startupEditor': 'none',
        'security.workspace.trust.enabled': false,
        'extensions.autoUpdate': false,
      },
      null,
      2,
    ),
  );

  await runTests({
    version: process.env.VSCODE_TEST_VERSION ?? 'stable',
    vscodeExecutablePath: process.env.VSCODE_EXECUTABLE,
    extensionDevelopmentPath: repoRoot,
    extensionTestsPath: path.join(__dirname, 'suite', 'index.js'),
    launchArgs: [
      ws,
      '--user-data-dir',
      userDir,
      '--disable-extensions',
      '--disable-workspace-trust',
      '--skip-welcome',
      // Electron refuses to run as root (CI containers) without --no-sandbox
      ...(process.platform === 'linux' && process.getuid?.() === 0 ? ['--no-sandbox', '--disable-gpu'] : []),
    ],
    extensionTestsEnv: { DD_E2E_WORKSPACE: ws, DD_E2E_DLC: dlc },
  });
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
