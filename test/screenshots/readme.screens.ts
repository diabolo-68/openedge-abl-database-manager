import { test } from '@playwright/test';
import { Session, command, dismissNotifications, expand, launch, shot, treeItem, webview } from './harness';

let s: Session;

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  s = await launch();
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
