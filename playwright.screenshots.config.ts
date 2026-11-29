import { defineConfig } from '@playwright/test';

/**
 * README screenshots (`npm run screenshots`, one shot: `npm run screenshots -- -g "data panel"`).
 * Not part of the test suites. Output: ../vscode-extension-pictures/openedge-abl-database-manager (SCREENSHOT_DIR).
 */
export default defineConfig({
  testDir: './test/screenshots',
  testMatch: '**/*.screens.ts',
  timeout: 600_000,
  expect: { timeout: 15_000 },
  retries: 0,
  workers: 1,
  reporter: [['list']],
  outputDir: 'test/.work/screenshots-results',
});
