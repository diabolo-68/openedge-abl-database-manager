import * as assert from 'node:assert';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import type { ToWebview } from '../../../src/data/messages';
import type { TablePanel } from '../../../src/data/tablePanel';
import type { SchemaNode } from '../../../src/schema/schemaTree';
import { lastOf, openPanel } from './03-data.test';
import { EXTENSION_ID, getApi, waitFor } from './helpers';

const ws = process.env.DD_E2E_WORKSPACE!;

describe('Phase 6 — productivity', () => {
  let panel: TablePanel;

  before(async () => {
    panel = await openPanel('Customer');
    await waitFor(() => lastOf(panel, 'result'), 'result');
  });
  after(() => panel?.dispose());

  it('adds favourites and shows them in the tree (database independent)', async () => {
    const api = await getApi();
    const s = api.sessions.list()[0];
    await vscode.commands.executeCommand('ablDbManager.addFavourite', { sessionId: s.id, db: 's2k', table: 'Order', group: 'Sales' });
    await vscode.commands.executeCommand('ablDbManager.addFavourite', { sessionId: s.id, db: 's2k', table: 'Customer', group: 'Sales' });
    const roots = await api.tree.getChildren();
    assert.strictEqual(roots[0].kind, 'favRoot');
    const groups = await api.tree.getChildren(roots[0]);
    assert.deepStrictEqual(groups.map((g) => (g as { group: string }).group), ['Sales']);
    const tables = await api.tree.getChildren(groups[0]);
    assert.deepStrictEqual(tables.map((t) => (t.kind === 'table' ? t.table.name : t.kind)), ['Customer', 'Order']);
    assert.match(String(api.tree.getTreeItem(tables[0]).contextValue), /\.fav$/);
  });

  it('toggles a favourite from the panel and renames / deletes a group', async () => {
    const api = await getApi();
    const on = await vscode.commands.executeCommand('ablDbManager.toggleFavourite', { panelKey: panel.key });
    assert.strictEqual(on, false); // Customer was a favourite
    assert.strictEqual(api.favourites.isFavourite('Customer'), false);
    await vscode.commands.executeCommand('ablDbManager.renameFavouriteGroup', { group: 'Sales', name: 'Orders' });
    assert.deepStrictEqual(api.favourites.tables('Orders'), ['Order']);
    await vscode.commands.executeCommand('ablDbManager.deleteFavouriteGroup', { group: 'Orders', confirm: false });
    assert.deepStrictEqual(api.favourites.groups(), []);
    const roots = await api.tree.getChildren();
    assert.ok(!roots.some((n: SchemaNode) => n.kind === 'favRoot'));
  });

  it('saves a query and applies it again (with filters and sort)', async () => {
    const api = await getApi();
    await panel.run('country = "USA"', { Name: 'a' }, [{ field: 'Name', desc: true }]);
    const q = await vscode.commands.executeCommand('ablDbManager.saveQuery', { panelKey: panel.key, name: 'usa-a' });
    assert.ok(q);
    assert.deepStrictEqual(api.savedQueries.get('s2k', 'Customer', 'usa-a'), { name: 'usa-a', where: 'country = "USA"', filters: { Name: 'a' }, sort: [{ field: 'Name', desc: true }] });
    await panel.run('', {}, []);
    // listen for the message (panel.posted keeps only the last 200 messages, so indexes are not stable)
    let set: ToWebview | undefined;
    const sub = panel.onDidPost((m) => {
      if (m.type === 'setQuery') set = m;
    });
    await vscode.commands.executeCommand('ablDbManager.openSavedQuery', { panelKey: panel.key, name: 'usa-a' });
    sub.dispose();
    assert.ok(set && set.type === 'setQuery' && set.filters?.Name === 'a');
    // the webview runs it: the next result uses the saved query
    await waitFor(() => panel.lastQuery?.userWhere === 'country = "USA"' && panel.lastQuery?.filters?.Name === 'a', 'saved query run by the webview');
    await vscode.commands.executeCommand('ablDbManager.deleteSavedQuery', { panelKey: panel.key, name: 'usa-a' });
    assert.deepStrictEqual(api.savedQueries.list('s2k', 'Customer'), []);
  });

  it('compares two records in the diff editor', async () => {
    const rows = lastOf(panel, 'result')!.rows;
    const diff = (await vscode.commands.executeCommand('ablDbManager.row.compare', { panelKey: panel.key, rowids: [rows[0].r, rows[1].r] })) as string[];
    assert.ok(diff.includes('CustNum'));
    await waitFor(() => vscode.window.tabGroups.all.some((g) => g.tabs.some((t) => t.input instanceof vscode.TabInputTextDiff)), 'diff editor');
    await vscode.commands.executeCommand('workbench.action.closeActiveEditor');
  });

  it('digs into the table under the cursor of an ABL editor', async () => {
    const file = path.join(ws, 'src', 'dig.p');
    fs.writeFileSync(file, 'for each Order no-lock where Order.OrderNum = 1:\nend.\n');
    const doc = await vscode.workspace.openTextDocument(file);
    const ed = await vscode.window.showTextDocument(doc);
    ed.selection = new vscode.Selection(new vscode.Position(0, 12), new vscode.Position(0, 12));
    const p = (await vscode.commands.executeCommand('ablDbManager.openTableAtCursor')) as TablePanel;
    assert.strictEqual(p.ref.table, 'Order');
    p.dispose();
    const p2 = (await vscode.commands.executeCommand('ablDbManager.openTableAtCursor', { word: 's2k.Customer.Name' })) as TablePanel;
    assert.strictEqual(p2.ref.table, 'Customer');
  });

  it('opens a second panel for the same table on request', async () => {
    const api = await getApi();
    const s = api.sessions.list()[0];
    const second = (await vscode.commands.executeCommand('ablDbManager.openTableInNewPanel', { sessionId: s.id, db: 's2k', table: 'Customer' })) as TablePanel;
    assert.notStrictEqual(second, panel);
    second.dispose();
  });

  it('declares its keyboard shortcuts', async () => {
    const ext = vscode.extensions.getExtension(EXTENSION_ID)!;
    const keys = (ext.packageJSON.contributes.keybindings as { command: string }[]).map((k) => k.command);
    assert.ok(keys.includes('ablDbManager.openTableAtCursor'));
    assert.ok(keys.includes('ablDbManager.filterTables'));
  });
});
