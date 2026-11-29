import { expect, test } from '@playwright/test';
import { Session, command, launch, shot, treeItem, unionBox } from './harness';

/** Restricted Mode: an untrusted workspace shows the configuration, starts no OpenEdge session */
let s: Session;

test.beforeAll(async () => {
  // trust enabled, no startup prompt: the fixture workspace opens in Restricted Mode
  s = await launch({ 'security.workspace.trust.enabled': true, 'security.workspace.trust.startupPrompt': 'never' });
});

test.afterAll(async () => {
  await s?.close();
});

test('restricted mode', async () => {
  await command(s, 'ABL Database Manager: Show Database Manager');
  const rows = s.page.locator('.part.sidebar .monaco-list-row', { hasText: 'Restricted Mode: trust the workspace' });
  const hint = rows.first();
  await hint.waitFor({ timeout: 30_000 });
  // expanding a database starts nothing: it explains why
  await treeItem(s, 's2k').locator('.monaco-tl-twistie').click();
  await s.page.waitForTimeout(1500);
  await expect(rows).toHaveCount(2);
  await shot(s, 'restricted-mode', await unionBox(s, [s.page.locator('.part.sidebar .composite.title'), hint, rows.nth(1)], 6));
  // no backend process was started: the log has no "starting backend" line
  await command(s, 'ABL Database Manager: Show Log');
  await s.page.waitForTimeout(1000);
  await expect(s.page.locator('.part.panel')).not.toContainText('starting backend');
});
