import { test } from '@playwright/test';
import { Session, command, dismissNotifications, expand, gif, launch, shot, treeItem, unionBox, webview } from './harness';

let s: Session;

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  // the character tools are what a dev container / Linux user sees
  s = await launch({ 'ablDbManager.tools.mode': 'terminal', 'ablDbManager.monitor.intervalSeconds': 1 });
});

test.afterAll(async () => {
  await s?.close();
});

test('database tree', async () => {
  await command(s, 'ABL Database Manager: Show Database Manager');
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

test('query panel', async () => {
  const grid = await webview(s, 'tbody tr td');
  const q = grid.locator('#query');
  await grid.locator('#clear').click();
  await s.page.waitForTimeout(1200);
  const editor = await s.page.locator('.part.editor').boundingBox();
  const box = { x: Math.round(editor!.x), y: Math.round(editor!.y), width: Math.round(editor!.width), height: 330 };
  await gif(s, 'query-completion', box, async (frame) => {
    await q.click();
    await frame();
    for (const ch of 'co') {
      await q.press(ch);
      await frame();
    }
    await q.press('Control+Space');
    await s.page.waitForTimeout(300);
    await frame();
    await frame();
    await q.press('Enter');
    await frame();
    for (const ch of '= "USA" and bal') {
      await q.press(ch === ' ' ? 'Space' : ch);
      if (ch === ' ' || ch === '"') await frame();
    }
    await q.press('Control+Space');
    await s.page.waitForTimeout(300);
    await frame();
    await frame();
    await q.press('Enter');
    for (const ch of '> 1000') await q.press(ch === ' ' ? 'Space' : ch);
    await frame();
    await q.press('Enter');
    await s.page.waitForTimeout(1500);
    await frame();
    await frame();
    await grid.locator('#raw').click();
    await s.page.waitForTimeout(500);
    await frame();
    await frame();
    await frame();
    await grid.locator('#raw').click();
    await s.page.waitForTimeout(500);
    await frame();
  }, 250);
  // still image of the completion list
  await q.fill('country = "USA" and s');
  await q.press('End');
  await q.press('Control+Space');
  await s.page.waitForTimeout(400);
  await shot(s, 'query-completion', box);
  await q.press('Escape');
  // named views: hide a few columns, save them as a view, show the view list
  await grid.locator('#columns').click();
  for (const f of ['Address', 'Address2', 'Phone', 'Fax', 'Contact', 'Comments', 'EmailAddress']) {
    await grid.locator(`#columnsPanel li[data-field="${f}"] input[type=checkbox]`).uncheck();
  }
  await grid.locator('#columnsPanel button', { hasText: 'Close' }).click();
  await grid.locator('#views').click();
  const pick = s.page.locator('.quick-input-widget:visible input');
  await pick.waitFor();
  await s.page.locator('.quick-input-widget .monaco-list-row', { hasText: 'Save the current columns' }).click();
  await pick.waitFor();
  await pick.fill('Contacts');
  await s.page.keyboard.press('Enter');
  await s.page.waitForTimeout(800);
  await grid.locator('#views').click();
  await pick.waitFor();
  await s.page.waitForTimeout(400);
  await shot(s, 'named-views', await unionBox(s, [s.page.locator('.quick-input-widget'), s.page.locator('.part.editor')], 0).then((r) => ({ ...r, height: 330 })));
  await s.page.keyboard.press('Escape');
});

test('schema and fields', async () => {
  // Columns panel: field filter
  const grid = await webview(s, 'tbody tr td');
  await grid.locator('#columns').click();
  await grid.locator('#columnsFilter').fill('a');
  await s.page.waitForTimeout(400);
  const editor = await s.page.locator('.part.editor').boundingBox();
  await shot(s, 'columns-filter', { x: Math.round(editor!.x + editor!.width - 520), y: Math.round(editor!.y), width: 520, height: 420 });
  await grid.locator('#columnsFilter').fill('');
  await grid.locator('#columnsPanel button', { hasText: 'Close' }).click();

  // tree: filter the fields of a table
  const fieldsRow = s.page.locator('.part.sidebar .monaco-list-row[aria-label^="Fields"]').first();
  await fieldsRow.hover();
  await fieldsRow.locator('.action-label[aria-label^="Filter Fields"]').click();
  const input = s.page.locator('.quick-input-widget:visible input');
  await input.waitFor();
  await input.fill('cust, phone, sales');
  await s.page.keyboard.press('Enter');
  await s.page.mouse.move(5, 300); // no hover tooltip in the picture
  await s.page.waitForTimeout(1200);
  await shot(s, 'field-filter', await unionBox(s, [treeItem(s, 's2k'), treeItem(s, 'Customer'), s.page.locator('.part.sidebar .monaco-list-row[aria-label^="SalesRep"]').first()], 6));
  await fieldsRow.hover();
  await fieldsRow.locator('.action-label[aria-label^="Clear Field Filter"]').click();

  // table types
  await command(s, 'ABL Database Manager: Table Types…');
  await s.page.locator('.quick-input-widget:visible').waitFor();
  await s.page.waitForTimeout(400);
  await shot(s, 'table-types', await unionBox(s, [s.page.locator('.quick-input-widget')], 8));
  await s.page.keyboard.press('Escape');
});

test('database log', async () => {
  const fs = await import('node:fs');
  const path = await import('node:path');
  const lg = path.join(s.workspace, 'db', 's2k.lg');
  const stamp = (d: Date) => `${d.getFullYear()}/${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getDate()).padStart(2, '0')}@${d.toTimeString().slice(0, 8)}.000+0100`;
  const lines = [
    'I ABL     5: (452)   Login by alice on batch.',
    'I ABL     6: (452)   Login by bob on /dev/pts/3.',
    'W ABL     5: (5408)  WARNING: -l exceeded. Automatically increasing from 10 to 20.',
    'I ABL     5: (453)   Logout by alice on batch.',
    'F BROKER  0: (915)   Lock table overflow, increase -L on server',
    'I ABL     6: (708)   Userid is now bob.',
  ];
  // focus the workbench: a webview with the focus keeps F1 for itself
  await s.page.locator('.part.sidebar .composite.title').click();
  await command(s, 'ABL Database Manager: Open Database Log');
  const log = await webview(s, '#logRows .log-row');
  // highlight rules: logins in green (matched text), lock table problems on the whole line
  await log.locator('#highlights').click();
  await log.locator('#addRule').click();
  await log.locator('#logHighlights .rule-text').nth(0).fill('Login by');
  await log.locator('#logHighlights .rule').nth(0).locator('.swatch[title="#89d185"]').click();
  await log.locator('#addRule').click();
  await log.locator('#logHighlights .rule-text').nth(1).fill('lock table');
  await log.locator('#logHighlights .rule').nth(1).locator('select').selectOption('line');
  await log.locator('#logHighlights .rule').nth(1).locator('.swatch[title="#f0883e"]').click();
  await shot(s, 'database-log-highlights', s.page.locator('.part.editor'));
  await log.locator('#saveRules').click();
  await s.page.waitForTimeout(500);
  const editor = await s.page.locator('.part.editor').boundingBox();
  const box = { x: Math.round(editor!.x), y: Math.round(editor!.y), width: Math.round(editor!.width), height: Math.round(editor!.height) };
  await gif(s, 'database-log', box, async (frame) => {
    await frame();
    for (const l of lines) {
      fs.appendFileSync(lg, `[${stamp(new Date())}] P-${l.includes('BROKER') ? 4711 : 5200} T-1 ${l}\n`);
      await s.page.waitForTimeout(1300);
      await frame();
    }
    await log.locator('#filterLevel').selectOption('warning');
    await s.page.waitForTimeout(800);
    await frame();
    await frame();
    await log.locator('#logRows .log-row').last().click();
    await s.page.waitForTimeout(500);
    await frame();
    await frame();
  }, 500);
  await shot(s, 'database-log', s.page.locator('.part.editor'));
  await log.locator('#filterLevel').selectOption('');
  await command(s, 'View: Close All Editors');
});

test('database analysis', async () => {
  await s.page.locator('.part.sidebar .composite.title').click();
  await command(s, 'ABL Database Manager: Analyze Database (dbanalys)');
  // single-user database: ABL Database Manager releases it while proutil runs
  const go = s.page.getByRole('dialog').getByRole('button', { name: 'Continue' });
  await go.waitFor({ timeout: 15000 });
  await go.click();
  const report = await webview(s, '#dbaTable tbody tr', 120_000);
  await report.locator('#dbaFilter').fill('PUB');
  await report.locator('#dbaFilter').fill('');
  await s.page.waitForTimeout(500);
  await shot(s, 'database-analysis', s.page.locator('.part.editor'));
  await command(s, 'View: Close All Editors');
});

test('tools menu and data dictionary', async () => {
  await command(s, 'View: Close All Editors');
  await command(s, 'ABL Database Manager: Show Database Manager');
  await expand(s, 's2k'); // starts the backend: the tools are offered on connected databases
  await treeItem(s, 'Customer').waitFor();
  const db = treeItem(s, 's2k');
  await db.click({ button: 'right' });
  const menu = s.page.locator('.context-view .monaco-menu');
  await menu.waitFor();
  await shot(s, 'tools-menu', await unionBox(s, [db, menu]));
  await s.page.keyboard.press('Escape');
  await command(s, 'ABL Database Manager: Open Data Dictionary');
  // single-user database: confirm that ABL Database Manager releases it while the tool runs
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
  await command(s, 'ABL Database Manager: Show Database Manager');
  await expand(s, 's2k');
  // read a few tables, so the table activity charts have several bars
  for (const table of ['Customer', 'Item', 'Order', 'Invoice', 'InventoryTrans']) {
    await treeItem(s, table).click();
    await s.page.waitForTimeout(1500);
  }
  // the focus back on the tree (F1 does not reach the palette from a webview); a click on s2k collapses it
  await treeItem(s, 's2k').click();
  await command(s, 'View: Close All Editors');
  await expand(s, 's2k');
  // data panel on OrderLine (left) to generate activity, monitor (right)
  await treeItem(s, 'OrderLine').click();
  await webview(s, 'tbody tr td');
  const db = treeItem(s, 's2k');
  await db.click({ button: 'right' });
  const item = s.page.locator('.context-view .monaco-menu .action-label', { hasText: 'Monitor Database' });
  await item.hover();
  await s.page.waitForTimeout(300);
  await item.click();
  // the menu can swallow a click while it opens: run the highlighted item with the keyboard
  if (await item.isVisible().catch(() => false)) await s.page.keyboard.press('Enter');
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
  // table activity (the tables read at the start of the test)
  await monitor.locator('.tabs button[data-tab="tables"]').click();
  await monitor.locator('.table-activity .bar-row').first().waitFor();
  await s.page.waitForTimeout(1500);
  await shot(s, 'monitor-tables', box);
  await command(s, 'View: Open Primary Side Bar');
});

test('connections outside the projects', async () => {
  const { execFileSync } = await import('node:child_process');
  const fs = await import('node:fs');
  const path = await import('node:path');
  const { createTestDb, findDlc } = await import('../support/oe');
  const dlc = findDlc()!;
  const dir = path.join(s.workspace, 'otherdbs');
  createTestDb(dlc, dir, 'extra');
  createTestDb(dlc, dir, 'legacy');
  const port = 22000 + Math.floor(Math.random() * 8000);
  const bin = (n: string) => path.join(dlc, 'bin', process.platform === 'win32' ? `${n}.bat` : n);
  execFileSync(bin('proserve'), ['extra', '-S', String(port), '-n', '10'], { cwd: dir, env: { ...process.env, DLC: dlc }, stdio: 'ignore', shell: process.platform === 'win32' });
  try {
    await command(s, 'View: Close All Editors');
    // workspace databases of the OpenEdge ABL - Project Manager + a quick connection
    fs.writeFileSync(
      path.join(s.workspace, '.vscode', 'openedge-workspace-databases.json'),
      JSON.stringify({ databases: [{ name: 'extra', path: 'otherdbs/extra', server: 'localhost', port: String(port), dlc: '12.8' }] }),
    );
    const settingsFile = path.join(s.workspace, '.vscode', 'settings.json');
    const settings = JSON.parse(fs.readFileSync(settingsFile, 'utf8'));
    settings['ablDbManager.connections'] = [{ name: 'legacy', connect: `-db ${path.join(dir, 'legacy')} -1` }];
    fs.writeFileSync(settingsFile, JSON.stringify(settings, null, 2));
    await command(s, 'ABL Database Manager: Show Database Manager');
    await treeItem(s, 'legacy').waitFor({ timeout: 30000 });
    await command(s, 'View: Collapse All');
    await command(s, 'ABL Database Manager: Check Connections');
    await s.page.waitForTimeout(3000);
    await shot(s, 'connections-tree', await unionBox(s, [s.page.locator('.part.sidebar .composite.title'), treeItem(s, 'extra'), treeItem(s, 'legacy'), treeItem(s, 's2k')], 6));
    // start / stop the server of a database on this machine
    await treeItem(s, 'extra').click({ button: 'right' });
    const menu = s.page.locator('.context-view .monaco-menu');
    await menu.waitFor();
    await shot(s, 'database-server-menu', await unionBox(s, [treeItem(s, 'extra'), menu]));
    await s.page.keyboard.press('Escape');
    // user id / password prompt (stored in VS Code SecretStorage)
    await treeItem(s, 'legacy').click({ button: 'right' });
    const item = s.page.getByRole('menuitem', { name: 'Set User ID and Password…' });
    await item.hover();
    await s.page.keyboard.press('Enter');
    const input = s.page.locator('.quick-input-widget:visible input');
    await input.waitFor();
    await input.fill('dd');
    await s.page.keyboard.press('Enter');
    await s.page.waitForTimeout(500);
    await input.fill('s3cret');
    await shot(s, 'credentials-prompt', await unionBox(s, [s.page.locator('.quick-input-widget')], 12));
    await s.page.keyboard.press('Escape');
  } finally {
    execFileSync(bin('proshut'), ['extra', '-by'], { cwd: dir, env: { ...process.env, DLC: dlc }, stdio: 'ignore', shell: process.platform === 'win32' });
  }
});

test('SQL workbench', async () => {
  const { execFileSync } = await import('node:child_process');
  const fs = await import('node:fs');
  const path = await import('node:path');
  const { createTestDb, findDlc } = await import('../support/oe');
  const dlc = findDlc()!;
  const dir = path.join(s.workspace, 'sqldbs');
  createTestDb(dlc, dir, 'sales');
  const port = 22000 + Math.floor(Math.random() * 8000);
  const bin = (n: string) => path.join(dlc, 'bin', process.platform === 'win32' ? `${n}.bat` : n);
  execFileSync(bin('proserve'), ['sales', '-S', String(port), '-n', '10'], { cwd: dir, env: { ...process.env, DLC: dlc }, stdio: 'ignore', shell: process.platform === 'win32' });
  try {
    await command(s, 'View: Close All Editors');
    const settingsFile = path.join(s.workspace, '.vscode', 'settings.json');
    const settings = JSON.parse(fs.readFileSync(settingsFile, 'utf8'));
    settings['ablDbManager.connections'] = [{ name: 'sales', connect: `-db ${path.join(dir, 'sales')} -H localhost -S ${port}` }];
    fs.writeFileSync(settingsFile, JSON.stringify(settings, null, 2));
    // workspace queries (SQL Queries view)
    const queries = path.join(s.workspace, '.vscode', 'sql');
    fs.mkdirSync(path.join(queries, 'reports'), { recursive: true });
    fs.writeFileSync(path.join(queries, 'reports', 'orders per month.sql'), '-- @db sales\nSELECT MONTH("OrderDate"), COUNT(*) FROM PUB."Order" GROUP BY MONTH("OrderDate");\n');
    fs.writeFileSync(path.join(queries, 'open invoices.sql'), '-- @db sales\nSELECT * FROM PUB."Invoice" WHERE "Amount" > "TotalPaid";\n');
    fs.writeFileSync(
      path.join(queries, 'balance-by-country.sql'),
      [
        '-- @db sales',
        '-- customers and open balance per country',
        'SELECT "Country", COUNT(*) AS "Customers", SUM("Balance") AS "Balance", MAX("CreditLimit") AS "Max credit"',
        'FROM PUB."Customer"',
        'WHERE "Balance" > :minimum',
        'GROUP BY "Country"',
        'ORDER BY 3 DESC;',
        '',
        'UPDATE PUB."Customer" SET "Comments" = \'checked\' WHERE "Country" = \'Finland\';',
        '',
      ].join('\n'),
    );
    await command(s, 'ABL Database Manager: Show Database Manager');
    await treeItem(s, 'sales').waitFor({ timeout: 30000 });
    await treeItem(s, 'balance-by-country').click();
    const editor = s.page.locator('.monaco-editor .view-lines');
    await editor.waitFor();
    await s.page.locator('.monaco-editor .view-line', { hasText: 'FROM PUB' }).click();
    await s.page.keyboard.press('Control+Enter');
    // the :minimum parameter
    const input = s.page.locator('.quick-input-widget:visible input');
    await input.waitFor();
    await input.fill('100');
    await shot(s, 'sql-parameter', await unionBox(s, [s.page.locator('.quick-input-widget')], 12));
    await s.page.keyboard.press('Enter');
    const results = await webview(s, 'table.sql-grid', 60_000);
    await results.locator('th[data-col="1"]').waitFor();
    await s.page.waitForTimeout(1500);
    await shot(s, 'sql-workbench');
    await expand(s, 'reports');
    await expand(s, 'History');
    await s.page.waitForTimeout(800);
    await shot(s, 'sql-queries', s.page.locator('.part.sidebar'));
    // completion of the tables and columns
    await s.page.locator('.monaco-editor .view-line', { hasText: 'UPDATE' }).click();
    await s.page.keyboard.press('End');
    await s.page.keyboard.press('Enter');
    await s.page.keyboard.press('Enter');
    await s.page.keyboard.type('SELECT * FROM PUB.Customer c WHERE c', { delay: 20 });
    await s.page.keyboard.press('Escape');
    await s.page.keyboard.type('.');
    const suggest = s.page.locator('.editor-widget.suggest-widget.visible');
    await suggest.waitFor({ timeout: 30000 });
    await s.page.waitForTimeout(1200);
    await shot(s, 'sql-completion', await unionBox(s, [s.page.locator('.monaco-editor .view-line', { hasText: 'WHERE c.' }), suggest], 40));
    await s.page.keyboard.press('Escape');
    // the query typed for the completion is not kept (no "save changes?" dialog when the editors close)
    await command(s, 'File: Revert File');
  } finally {
    await command(s, 'View: Close All Editors').catch(() => undefined);
    execFileSync(bin('proshut'), ['sales', '-by'], { cwd: dir, env: { ...process.env, DLC: dlc }, stdio: 'ignore', shell: process.platform === 'win32' });
  }
});

test('user activity in the monitor', async () => {
  const { execFileSync, spawn } = await import('node:child_process');
  type Child = ReturnType<typeof spawn>;
  const fs = await import('node:fs');
  const path = await import('node:path');
  const { createTestDb, findDlc, progresExe, repoRoot } = await import('../support/oe');
  const dlc = findDlc()!;
  const env = { ...process.env, DLC: dlc };
  const dir = path.join(s.workspace, 'busydbs');
  const fixtures = path.join(repoRoot, 'test', 'screenshots', 'fixtures');
  createTestDb(dlc, dir, 'orders');
  // the users alice, bob and carol, then a server and one batch client per user
  execFileSync(progresExe(dlc), ['-b', '-db', 'orders', '-1', '-p', path.join(fixtures, 'users.p')], { cwd: dir, env, stdio: 'ignore', windowsHide: true });
  const port = 22000 + Math.floor(Math.random() * 8000);
  const bin = (n: string) => path.join(dlc, 'bin', process.platform === 'win32' ? `${n}.bat` : n);
  execFileSync(bin('proserve'), ['orders', '-S', String(port), '-n', '20'], { cwd: dir, env, stdio: 'ignore', shell: process.platform === 'win32' });
  const clients: Child[] = [];
  const client = (user: string, param: string) =>
    clients.push(
      spawn(progresExe(dlc), ['-b', '-db', 'orders', '-H', 'localhost', '-S', String(port), '-U', user, '-P', 'x', '-p', path.join(fixtures, 'activityClient.p'), '-param', param], {
        cwd: dir,
        env,
        stdio: 'ignore',
        windowsHide: true,
      }),
    );
  try {
    client('alice', 'Customer,Order,OrderLine|3|read');
    client('carol', 'Item,Invoice|2|write');
    client('bob', 'Customer,SalesRep|1|lock');
    await command(s, 'View: Close All Editors');
    const settingsFile = path.join(s.workspace, '.vscode', 'settings.json');
    const settings = JSON.parse(fs.readFileSync(settingsFile, 'utf8'));
    settings['ablDbManager.connections'] = [{ name: 'orders', connect: `-db ${path.join(dir, 'orders')} -H localhost -S ${port}` }];
    fs.writeFileSync(settingsFile, JSON.stringify(settings, null, 2));
    await command(s, 'ABL Database Manager: Show Database Manager');
    const db = treeItem(s, 'orders');
    await db.waitFor({ timeout: 30000 });
    // connected: its tables are listed (the Monitor Database item is only on a connected database)
    await expand(s, 'orders');
    await treeItem(s, 'OrderLine').waitFor({ timeout: 60000 });
    await s.page.waitForTimeout(1000);
    await db.click({ button: 'right' });
    const item = s.page.locator('.context-view .monaco-menu .action-label', { hasText: 'Monitor Database' });
    await item.hover();
    await s.page.waitForTimeout(300);
    await item.click();
    if (await item.isVisible().catch(() => false)) await s.page.keyboard.press('Enter');
    const monitor = await webview(s, '.tabs');
    // F1 does not reach the palette from a focused webview: focus its editor tab first
    const tab = s.page.locator('.tab', { hasText: 'Monitor · orders' });
    await tab.click();
    await command(s, 'View: Close Primary Side Bar');
    // an earlier test can leave the (empty) secondary side bar open
    if (await s.page.locator('.part.auxiliarybar').isVisible()) await command(s, 'View: Toggle Secondary Side Bar Visibility');
    await monitor.locator('.tabs button[data-tab="userActivity"]').click();
    await monitor.locator('#snapshots').check();
    // the clients have read their tables and bob holds his locks
    await monitor.locator('.card[data-chart="users-locks"] .bar-row').first().waitFor({ timeout: 60000 });
    await monitor.locator('.card[data-chart="users-reads"] .bar-row', { hasText: 'alice' }).waitFor({ timeout: 60000 });
    await s.page.waitForTimeout(2500);
    await dismissNotifications(s);
    await shot(s, 'monitor-users');
    // drill-down: the tables carol reads and writes
    // the page is redrawn every second: a click can land on a bar that was just replaced, so retry
    for (let i = 0; i < 5 && !(await monitor.locator('.breadcrumb').isVisible()); i++) {
      await monitor.locator('.card[data-chart="users-reads"] .bar-row', { hasText: 'carol' }).click();
      await s.page.waitForTimeout(500);
    }
    await monitor.locator('.card[data-chart="user-tables-reads"] .bar-row').first().waitFor({ timeout: 30000 });
    // no hover highlight on the bar under the mouse
    await s.page.mouse.move(700, 800);
    await s.page.waitForTimeout(1500);
    await shot(s, 'monitor-user-tables');
  } finally {
    for (const c of clients) c.kill();
    await s.page.locator('.tab', { hasText: 'Monitor · orders' }).click({ timeout: 5000 }).catch(() => undefined);
    await command(s, 'View: Close All Editors').catch(() => undefined);
    await command(s, 'View: Open Primary Side Bar').catch(() => undefined);
    execFileSync(bin('proshut'), ['orders', '-by'], { cwd: dir, env, stdio: 'ignore', shell: process.platform === 'win32' });
  }
});
