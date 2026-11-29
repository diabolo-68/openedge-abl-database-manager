import * as path from 'node:path';
import { runTests } from '@vscode/test-electron';
import { repoRoot } from '../support/oe';
import { prepare } from './prepare';

async function main(): Promise<void> {
  // Fresh fixture workspace + database for every run
  const { workspace: ws, userDir, dlc } = prepare('e2e');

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
    extensionTestsEnv: { DD_E2E_WORKSPACE: ws, DD_E2E_DLC: dlc, DD_E2E_GREP: process.env.DD_E2E_GREP ?? '' },
  });
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
