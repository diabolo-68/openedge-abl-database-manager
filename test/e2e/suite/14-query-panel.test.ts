import * as assert from 'node:assert';
import * as vscode from 'vscode';
import { EMPTY_LAYOUT, type ToWebview } from '../../../src/data/messages';
import type { TablePanel } from '../../../src/data/tablePanel';
import { lastOf, openPanel } from './03-data.test';
import { getApi, waitFor } from './helpers';

/** Collects the messages of one type posted while fn runs */
async function postedDuring<T extends ToWebview['type']>(panel: TablePanel, type: T, fn: () => Thenable<unknown>): Promise<Extract<ToWebview, { type: T }>[]> {
  const got: Extract<ToWebview, { type: T }>[] = [];
  const sub = panel.onDidPost((m) => {
    if (m.type === type) got.push(m as Extract<ToWebview, { type: T }>);
  });
  try {
    await fn();
  } finally {
    sub.dispose();
  }
  return got;
}

describe('Query panel (11.5)', () => {
  let panel: TablePanel;

  before(async () => {
    panel = await openPanel('Customer');
    await waitFor(() => lastOf(panel, 'result'), 'result');
  });
  after(async () => {
    await vscode.workspace.getConfiguration('ablDbManager.query').update('filterAsYouType', undefined, vscode.ConfigurationTarget.Global);
    for (const v of ['short', 'money']) await vscode.commands.executeCommand('ablDbManager.deleteView', { panelKey: panel.key, name: v });
    await vscode.commands.executeCommand('ablDbManager.openView', { panelKey: panel.key, name: '' });
    panel?.dispose();
  });

  it('saves the current columns as a named view and applies it again', async () => {
    const shortLayout = { ...EMPTY_LAYOUT, hidden: ['Address', 'Address2', 'Phone', 'Fax', 'EmailAddress', 'Comments'], order: ['Name', 'CustNum'] };
    // the webview reports column changes with a 'layout' message
    await panel.handle({ type: 'layout', layout: shortLayout });
    const saved = await postedDuring(panel, 'layout', () => vscode.commands.executeCommand('ablDbManager.saveView', { panelKey: panel.key, name: 'short' }));
    assert.strictEqual(saved.at(-1)?.view, 'short');
    assert.strictEqual(panel.currentView, 'short');

    // back to the default columns, then the view again
    const reset = await postedDuring(panel, 'layout', () => vscode.commands.executeCommand('ablDbManager.openView', { panelKey: panel.key, name: '' }));
    assert.deepStrictEqual(reset.at(-1)?.layout, EMPTY_LAYOUT);
    assert.strictEqual(panel.currentView, undefined);
    const applied = await postedDuring(panel, 'layout', () => vscode.commands.executeCommand('ablDbManager.openView', { panelKey: panel.key, name: 'short' }));
    assert.deepStrictEqual(applied.at(-1)?.layout.hidden, shortLayout.hidden);
    assert.deepStrictEqual(panel.currentLayout.order, ['Name', 'CustNum']);

    // a change of the columns in the webview leaves the view
    await panel.handle({ type: 'layout', layout: { ...shortLayout, hidden: [] } });
    assert.strictEqual(panel.currentView, undefined);
  });

  it('re-runs the query when a view changes the formats', async () => {
    await panel.run('custnum > 0', {}, []);
    await panel.handle({ type: 'layout', layout: { ...EMPTY_LAYOUT, formats: { Balance: '>>>>>>9' } } });
    await vscode.commands.executeCommand('ablDbManager.saveView', { panelKey: panel.key, name: 'money' });
    await vscode.commands.executeCommand('ablDbManager.openView', { panelKey: panel.key, name: '' });
    const results = await postedDuring(panel, 'result', () => vscode.commands.executeCommand('ablDbManager.openView', { panelKey: panel.key, name: 'money' }));
    assert.ok(results.length > 0, 'query re-run');
    const r = results.find((x) => !x.append)!;
    const bal = r.columns.findIndex((c) => c.key === 'Balance');
    assert.ok(r.rows.length > 0, `no rows: ${results.length} results, query ${r.query}, last ${JSON.stringify(panel.lastQuery)}`);
    assert.doesNotMatch(r.rows[0].d[bal], /[.,]\d\d$/, 'Balance formatted without decimals');
    assert.strictEqual(panel.lastQuery?.userWhere, 'custnum > 0');
  });

  it('remembers a view with a saved query', async () => {
    const api = await getApi();
    await panel.run('country = "USA"', {}, []);
    await vscode.commands.executeCommand('ablDbManager.saveQuery', { panelKey: panel.key, name: 'usa-short', view: 'short' });
    assert.strictEqual(api.savedQueries.get('s2k', 'Customer', 'usa-short')?.view, 'short');
    await vscode.commands.executeCommand('ablDbManager.openView', { panelKey: panel.key, name: '' });
    const layouts = await postedDuring(panel, 'layout', () => vscode.commands.executeCommand('ablDbManager.openSavedQuery', { panelKey: panel.key, name: 'usa-short' }));
    assert.strictEqual(layouts.at(-1)?.view, 'short');
    await waitFor(() => panel.lastQuery?.userWhere === 'country = "USA"', 'saved query run by the webview');
    await vscode.commands.executeCommand('ablDbManager.deleteSavedQuery', { panelKey: panel.key, name: 'usa-short' });
  });

  it('passes filter as you type to the webview', async () => {
    await vscode.workspace.getConfiguration('ablDbManager.query').update('filterAsYouType', true, vscode.ConfigurationTarget.Global);
    const inits = await postedDuring(panel, 'init', () => panel.handle({ type: 'ready' }));
    assert.strictEqual(inits.at(-1)?.filterDelay, 500);
    await vscode.workspace.getConfiguration('ablDbManager.query').update('filterAsYouType', false, vscode.ConfigurationTarget.Global);
    const off = await postedDuring(panel, 'init', () => panel.handle({ type: 'ready' }));
    assert.strictEqual(off.at(-1)?.filterDelay, 0);
  });
});
