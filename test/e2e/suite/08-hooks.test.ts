import * as assert from 'node:assert';
import * as vscode from 'vscode';
import type { RecordEditor } from '../../../src/data/recordEditor';
import type { TablePanel } from '../../../src/data/tablePanel';
import { lastOf, openPanel } from './03-data.test';
import { getApi, waitFor } from './helpers';

describe('Phase 8 — customisation hooks', () => {
  let panel: TablePanel | undefined;
  const cfg = () => vscode.workspace.getConfiguration('ablDbManager');

  before(async () => {
    await cfg().update('hooks.procedure', 'hooks/myHooks.p', vscode.ConfigurationTarget.Workspace);
    await cfg().update('databaseColors', { s2k: '#2e7d32' }, vscode.ConfigurationTarget.Workspace);
    await cfg().update('panel.titleTemplate', '[<PROFILE>] <DB>.<TABLE>', vscode.ConfigurationTarget.Workspace);
    const s = (await getApi()).sessions.list()[0];
    // the settings change restarts the backend with the hooks procedure
    await waitFor(async () => (await s.hooks()).loaded && s.state === 'ready', 'hooks loaded', 30000);
  });

  after(async () => {
    panel?.dispose();
    await cfg().update('hooks.procedure', undefined, vscode.ConfigurationTarget.Workspace);
    await cfg().update('databaseColors', undefined, vscode.ConfigurationTarget.Workspace);
    await cfg().update('panel.titleTemplate', undefined, vscode.ConfigurationTarget.Workspace);
    const s = (await getApi()).sessions.list()[0];
    await waitFor(async () => !(await s.hooks()).configured, 'hooks removed');
  });

  it('reports the loaded hooks', async () => {
    const h = await (await getApi()).sessions.list()[0].hooks();
    assert.ok(h.hooks.includes('CustomQuery'));
    assert.strictEqual(h.error, '');
  });

  it('applies CustomShowField, GetFilterValue, CustomQuery, title template and accent colour', async () => {
    panel = await openPanel('Customer');
    assert.strictEqual(panel.panel.title, '[default] s2k.Customer');
    const init = await waitFor(() => lastOf(panel!, 'init'), 'init');
    assert.ok(init.layout.hidden.includes('Comments'), 'Comments hidden by CustomShowField: ' + JSON.stringify(init.layout) + JSON.stringify(init.filters));
    assert.deepStrictEqual(init.filters, { Country: 'USA' });
    assert.strictEqual(init.accent, '#2e7d32');
    // the webview runs the query with the hook filter; CustomQuery limits it to CustNum < 3100
    const result = await waitFor(() => lastOf(panel!, 'result'), 'result');
    assert.match(result.query, /CustNum < 3100/);
    assert.match(result.query, /Country begins "USA"/);
  });

  it('PreSave vetoes are shown in the record editor', async () => {
    const editor = (await vscode.commands.executeCommand('ablDbManager.row.add', { panelKey: panel!.key, rowids: [] })) as RecordEditor;
    await waitFor(() => editor.posted.find((m) => m.type === 'editorInit'), 'editorInit');
    const outcome = await editor.save({ CustNum: 99900, Name: 'forbidden' }, true);
    assert.strictEqual(outcome, undefined);
    const err = [...editor.posted].reverse().find((m) => m.type === 'error');
    assert.ok(err && err.type === 'error' && /PreSave hook/.test(err.message));
    editor.dispose();
  });

  it('PreDelete vetoes stop a delete', async () => {
    const r = await panel!.run('CustNum = 3000', {}, []);
    await vscode.commands.executeCommand('ablDbManager.row.delete', { panelKey: panel!.key, rowids: [r.rows[0].r], confirm: false });
    const n = await panel!.session.request<{ count: number }>('query.count', { db: 's2k', table: 'Customer', where: 'CustNum = 3000' });
    assert.strictEqual(n.count, 1);
  });
});
