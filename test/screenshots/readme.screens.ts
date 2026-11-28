import { test } from '@playwright/test';
import { Session, command, dismissNotifications, expand, gif, launch, shot, treeItem, unionBox, webview } from './harness';

let s: Session;

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  // the character tools are what a dev container / Linux user sees
  s = await launch({ 'datadigger.tools.mode': 'terminal', 'datadigger.monitor.intervalSeconds': 1 });
});

test.afterAll(async () => {
  await s?.close();
});

test('database tree', async () => {
  await command(s, 'DataDigger: Show DataDigger');
  await expand(s, 's2k');
  await expand(s, 'Customer');
  await expand(s, 'Fields');
  await treeItem(s, 'CustNum').waitFor();
  await dismissNotifications(s);
  await shot(s, 'tree', s.page.locator('.part.sidebar'));
  // open the table for the next shots
  await treeItem(s, 'Customer').click();
});

test('data panel', async () => {
  const grid = await webview(s, 'tbody tr td');
  await grid.locator('#query').fill('country = "USA" and balance > 1000');
  await grid.locator('input.filter[data-key="Name"]').fill('b');
  await grid.locator('#query').press('Enter');
  await s.page.waitForTimeout(1500);
  await grid.locator('th[data-key="Balance"] .label').click();
  await s.page.waitForTimeout(1500);
  await grid.locator('tbody tr').nth(1).locator('td').first().click();
  await grid.locator('tbody tr').nth(3).locator('td').first().click({ modifiers: ['Shift'] });
  await grid.locator('#grid').evaluate((g) => (g.scrollLeft = 0));
  await dismissNotifications(s);
  await shot(s, 'data-panel');
});

test('record editor', async () => {
  const grid = await webview(s, 'tbody tr td');
  await grid.locator('tbody tr').nth(1).locator('td').first().click();
  await grid.locator('#edit').click();
  await s.page.locator('.tab', { hasText: 'Edit Customer' }).waitFor();
  const editor = await webview(s, '#form .field-row');
  await editor.locator('#f_Phone').fill('(617) 555-0199');
  await editor.locator('#f_Phone').dispatchEvent('input');
  await s.page.waitForTimeout(800);
  await dismissNotifications(s);
  await shot(s, 'record-editor');
  await editor.locator('button', { hasText: 'Cancel' }).click();
});

test('tools menu and data dictionary', async () => {
  await command(s, 'View: Close All Editors');
  await command(s, 'DataDigger: Show DataDigger');
  await expand(s, 's2k'); // starts the backend: the tools are offered on connected databases
  await treeItem(s, 'Customer').waitFor();
  const db = treeItem(s, 's2k');
  await db.click({ button: 'right' });
  const menu = s.page.locator('.context-view .monaco-menu');
  await menu.waitFor();
  await shot(s, 'tools-menu', await unionBox(s, [db, menu]));
  await s.page.keyboard.press('Escape');
  await command(s, 'DataDigger: Open Data Dictionary');
  // single-user database: confirm that DataDigger releases it while the tool runs
  const confirm = s.page.getByRole('dialog').getByRole('button', { name: 'Continue' });
  await confirm.waitFor({ timeout: 15000 });
  await confirm.click();
  await s.page.locator('.terminal-wrapper').first().waitFor();
  await s.page.waitForTimeout(6000); // let the character Data Dictionary draw its menu
  await command(s, 'View: Toggle Maximized Panel');
  await s.page.waitForTimeout(1500);
  await shot(s, 'data-dictionary-terminal');
  await command(s, 'View: Toggle Maximized Panel');
  await command(s, 'Terminal: Kill All Terminals');
});

test('database monitor', async () => {
  await command(s, 'View: Close All Editors');
  await command(s, 'DataDigger: Show DataDigger');
  await expand(s, 's2k');
  // data panel on OrderLine (left) to generate activity, monitor (right)
  await treeItem(s, 'OrderLine').click();
  await webview(s, 'tbody tr td');
  const db = treeItem(s, 's2k');
  await db.click({ button: 'right' });
  await s.page.locator('.context-view .monaco-menu .action-label', { hasText: 'Monitor Database' }).click();
  await webview(s, '.charts .card');
  await command(s, 'View: Move Editor into Right Group');
  await command(s, 'View: Close Primary Side Bar');
  await s.page.waitForTimeout(1500);
  const grid = await webview(s, '#count');
  const right = s.page.locator('.part.editor .split-view-view').nth(1);
  const box = (await right.boundingBox())!;
  const busy = async (n: number) => {
    for (let i = 0; i < n; i++) await grid.locator('#count').click();
  };
  await busy(3);
  await s.page.waitForTimeout(3000);
  await gif(s, 'monitor-charts', box, async (frame) => {
    for (let i = 0; i < 24; i++) {
      if (i % 3 === 0) await busy(2);
      await s.page.waitForTimeout(700);
      await frame();
    }
  }, 350);
  await shot(s, 'monitor');
  const monitor = await webview(s, '.tabs');
  await monitor.locator('.tabs button[data-tab="areas"]').click();
  await s.page.waitForTimeout(1500);
  await shot(s, 'monitor-areas', box);
  await command(s, 'View: Open Primary Side Bar');
});
