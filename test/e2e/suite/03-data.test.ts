import * as assert from 'node:assert';
import * as vscode from 'vscode';
import type { ToWebview } from '../../../src/data/messages';
import type { TablePanel } from '../../../src/data/tablePanel';
import { getApi, waitFor } from './helpers';

type ResultMsg = Extract<ToWebview, { type: 'result' }>;

export async function openPanel(table: string): Promise<TablePanel> {
  const api = await getApi();
  const s = api.sessions.list()[0];
  const panel = (await vscode.commands.executeCommand('ablDbManager.openTable', { sessionId: s.id, db: 's2k', table })) as TablePanel;
  assert.ok(panel, 'panel opened');
  return panel;
}

export function lastOf<T extends ToWebview['type']>(panel: TablePanel, type: T): Extract<ToWebview, { type: T }> | undefined {
  return [...panel.posted].reverse().find((m) => m.type === type) as Extract<ToWebview, { type: T }> | undefined;
}

describe('Phase 3 — data browsing & querying', () => {
  let panel: TablePanel;

  before(async () => {
    panel = await openPanel('Customer');
  });

  after(() => panel?.dispose());

  it('opens the table in a webview and auto-runs the query from the real webview', async () => {
    const init = await waitFor(() => lastOf(panel, 'init'), 'init message');
    assert.strictEqual(init.table, 'Customer');
    assert.ok(init.fields.some((f) => f.name === 'CustNum'));
    const result = await waitFor(() => lastOf(panel, 'result'), 'first result (run sent by the webview)');
    assert.ok(result.rows.length > 0);
    assert.strictEqual(result.columns[0].key, 'CustNum');
  });

  it('reuses the panel for the same table', async () => {
    const again = await openPanel('Customer');
    assert.strictEqual(again, panel);
  });

  it('queries with where, column filters and sort', async () => {
    const r = await panel.run('country = "USA"', { Name: 'a' }, [{ field: 'Name', desc: false }]);
    assert.match(r.query, /where \(country = "USA"\) and \(Name begins "a"\) by Customer\.Name/);
    const i = r.columns.findIndex((c) => c.key === 'Name');
    assert.ok(r.rows.every((row) => String(row.v[i]).toLowerCase().startsWith('a')));
  });

  it('loads more rows on demand and counts', async () => {
    await panel.run('', {}, []);
    const first = panel.loadedRows;
    const next = await panel.more();
    assert.ok(next && next.rows.length > 0);
    assert.ok(panel.loadedRows > first);
    assert.strictEqual(await panel.count(), 1117);
    assert.strictEqual(lastOf(panel, 'count')?.count, 1117);
  });

  it('keeps successful queries in the history', async () => {
    await panel.run('custnum < 3100', {}, []);
    const h = lastOf(panel, 'history');
    assert.strictEqual(h?.history[0], 'custnum < 3100');
  });

  it('reports query and filter errors to the webview', async () => {
    await panel.handle({ type: 'run', where: 'nosuchfield = 1', filters: {}, sort: [] });
    assert.match(lastOf(panel, 'error')!.message, /Invalid query/);
    await panel.handle({ type: 'run', where: '', filters: { CustNum: 'abc' }, sort: [] });
    const err = lastOf(panel, 'error')!;
    assert.match(err.message, /not a number/);
    assert.strictEqual(err.field, 'CustNum');
  });

  it('applies format overrides from the layout', async () => {
    const api = await getApi();
    await panel.handle({ type: 'layout', layout: { hidden: ['Phone'], order: [], formats: { CreditLimit: '>>>>>>9' }, widths: {} } });
    const r = await panel.run('custnum = 3000', {}, []);
    const i = r.columns.findIndex((c) => c.key === 'CreditLimit');
    assert.match(r.rows[0].d[i], /^\d+$/);
    void api;
    await panel.handle({ type: 'layout', layout: { hidden: [], order: [], formats: {}, widths: {} } });
  });

  it('inserts a field and a USE-INDEX phrase from the tree', async () => {
    const api = await getApi();
    const s = api.sessions.list()[0];
    const fieldNode = { kind: 'field', session: s, db: 's2k', table: 'Customer', field: { name: 'Balance' } };
    await vscode.commands.executeCommand('ablDbManager.insertIntoQuery', fieldNode);
    assert.deepStrictEqual(lastOf(panel, 'insert'), { type: 'insert', text: 'Balance' });
    const idx = (await s.schema.indexes('s2k', 'Customer')).find((x) => x.name === 'Name')!;
    await vscode.commands.executeCommand('ablDbManager.insertIntoQuery', { kind: 'index', session: s, db: 's2k', table: 'Customer', index: idx });
    assert.deepStrictEqual(lastOf(panel, 'insert'), { type: 'insert', text: 'use-index Name' });
  });

  it('copies through the extension clipboard', async () => {
    await panel.handle({ type: 'copy', text: 'a\tb' });
    assert.strictEqual(await vscode.env.clipboard.readText(), 'a\tb');
  });

  it('opens extent fields as one column per element', async () => {
    const p = await openPanel('Salesrep');
    try {
      const r = (await waitFor(() => lastOf(p, 'result'), 'salesrep result')) as ResultMsg;
      assert.ok(r.columns.some((c) => c.key === 'MonthQuota[12]'));
    } finally {
      p.dispose();
    }
  });

  it('closes the server cursor when the panel is closed', async () => {
    const api = await getApi();
    const s = api.sessions.list()[0];
    const p = await openPanel('Order');
    await waitFor(() => lastOf(p, 'result'), 'order result');
    const before = (await s.request<{ count: number }>('query.openQueries')).count;
    p.dispose();
    await waitFor(async () => (await s.request<{ count: number }>('query.openQueries')).count < before, 'cursor closed');
  });
});
