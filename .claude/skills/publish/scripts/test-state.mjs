#!/usr/bin/env node
/**
 * Tracks whether the tests passed for the current source state of OpenEdge ABL - Database Manager (Windows, Linux, macOS).
 *
 * A fingerprint is computed over the extension, webview, ABL backend, test and build configuration files (the
 * "version" field of package.json / package-lock.json is ignored, so a version bump alone does not invalidate a test
 * run; line endings are normalised, so a Windows and a Linux checkout give the same fingerprint).
 *
 *   node .claude/skills/publish/scripts/test-state.mjs --check   prints UP_TO_DATE or STALE
 *   node .claude/skills/publish/scripts/test-state.mjs --run     runs typecheck, unit, integration (real ABL backend)
 *                                                                and e2e (VS Code) tests; records the fingerprint when all pass
 *
 * The integration and e2e tests need OpenEdge ($DLC): DD_REQUIRE_OPENEDGE=1 makes them fail instead of skipping.
 * On Linux without a display, the e2e tests run under xvfb-run.
 */
import { createHash } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '..', '..', '..', '..');
const stampFile = path.resolve(here, '..', '.test-stamp');
const PATHS = ['src', 'webview', 'abl', 'media', 'test/unit', 'test/integration', 'test/e2e', 'test/support', 'test/abl', 'test/fixtures',
  'package.json', 'package-lock.json', 'tsconfig.json', 'esbuild.mjs', 'vitest.config.ts', '.vscodeignore'];

export function fingerprint() {
  const out = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '-z', '--', ...PATHS], { cwd: repoRoot, encoding: 'utf8' });
  const files = out.split('\0').filter((f) => f && fs.statSync(path.join(repoRoot, f), { throwIfNoEntry: false })?.isFile()).sort();
  const total = createHash('sha256');
  for (const file of files) {
    let content = fs.readFileSync(path.join(repoRoot, file), 'utf8').replace(/\r\n/g, '\n');
    if (file === 'package.json' || file === 'package-lock.json') content = content.replace(/"version":\s*"[^"]*"/g, '"version": ""');
    total.update(`${file} ${createHash('sha256').update(content).digest('hex')}\n`);
  }
  return total.digest('hex');
}

function npm(script, wrap) {
  const isWin = process.platform === 'win32';
  const [cmd, args] = wrap ? [wrap[0], [...wrap.slice(1), 'npm', 'run', script]] : [isWin ? 'npm.cmd' : 'npm', ['run', script]];
  // npm.cmd needs a shell on Windows (Node refuses to spawn .cmd files directly)
  const r = spawnSync(cmd, args, { cwd: repoRoot, stdio: 'inherit', shell: isWin && !wrap, env: process.env });
  return r.status === 0;
}

function hasCommand(name) {
  return spawnSync(process.platform === 'win32' ? 'where' : 'which', [name], { stdio: 'ignore' }).status === 0;
}

const mode = process.argv[2];
if (mode === '--check' || mode === '-Check') {
  const recorded = fs.existsSync(stampFile) ? fs.readFileSync(stampFile, 'utf8').trim() : '';
  console.log(recorded === fingerprint() ? 'UP_TO_DATE' : 'STALE');
  process.exit(0);
}
if (mode === '--run' || mode === '-Run') {
  // A VS Code-spawned shell may carry ELECTRON_RUN_AS_NODE, which breaks the VS Code test instance.
  delete process.env.ELECTRON_RUN_AS_NODE;
  // The OpenEdge suites must run, not skip themselves.
  process.env.DD_REQUIRE_OPENEDGE = '1';
  const fp = fingerprint();
  fs.rmSync(stampFile, { force: true });
  const steps = [
    ['typecheck', 'TYPECHECK_FAILED'],
    ['test:unit', 'UNIT_TESTS_FAILED'],
    ['test:integration', 'INTEGRATION_TESTS_FAILED'],
    ['test:e2e', 'E2E_TESTS_FAILED'], // builds dist/ and compiles the e2e tests first
  ];
  for (const [script, failure] of steps) {
    const headless = script === 'test:e2e' && process.platform === 'linux' && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY;
    if (headless && !hasCommand('xvfb-run')) {
      console.log('E2E_TESTS_FAILED: no display and no xvfb-run (install xvfb)');
      process.exit(1);
    }
    if (!npm(script, headless ? ['xvfb-run', '-a'] : undefined)) {
      console.log(failure);
      process.exit(1);
    }
  }
  fs.writeFileSync(stampFile, fp + '\n');
  console.log('TESTS_PASSED');
  process.exit(0);
}
console.log('Usage: test-state.mjs --check | --run');
process.exit(2);
