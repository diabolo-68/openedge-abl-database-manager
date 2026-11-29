import * as assert from 'node:assert';
import * as vscode from 'vscode';
import type { SchemaNode } from '../../../src/schema/schemaTree';
import { getApi } from './helpers';

async function labels(nodes: SchemaNode[]): Promise<string[]> {
  const api = await getApi();
  return nodes.map((n) => String(api.tree.getTreeItem(n).label));
}

async function dbNode(): Promise<SchemaNode> {
  const api = await getApi();
  const roots = await api.tree.getChildren();
  const db = roots.find((n) => n.kind === 'db');
  assert.ok(db, 'db node');
  return db!;
}

describe('Phase 2 — schema browsing', () => {
  before(async () => {
    await vscode.commands.executeCommand('ablDbManager.clearTableFilter');
  });

  it('shows the project databases at the root', async () => {
    const api = await getApi();
    const roots = await api.tree.getChildren();
    assert.deepStrictEqual(await labels(roots), ['s2k']);
    const item = api.tree.getTreeItem(roots[0]);
    assert.strictEqual(item.contextValue, 'db.connected');
  });

  it('lists the tables of a database', async () => {
    const api = await getApi();
    const tables = await labels(await api.tree.getChildren(await dbNode()));
    assert.ok(tables.includes('Customer'));
    assert.ok(tables.includes('Order'));
    assert.ok(!tables.some((t) => t.startsWith('_')));
  });

  it('filters tables through the command', async () => {
    const api = await getApi();
    await vscode.commands.executeCommand('ablDbManager.filterTables', 'order*');
    assert.deepStrictEqual(await labels(await api.tree.getChildren(await dbNode())), ['Order', 'OrderLine']);
    await vscode.commands.executeCommand('ablDbManager.filterTables', 'field:CreditLimit');
    assert.deepStrictEqual(await labels(await api.tree.getChildren(await dbNode())), ['Customer']);
    await vscode.commands.executeCommand('ablDbManager.clearTableFilter');
    assert.strictEqual(api.tree.filter, '');
  });

  it('shows fields and indexes of a table', async () => {
    const api = await getApi();
    await vscode.commands.executeCommand('ablDbManager.filterTables', 'customer');
    const [customer] = await api.tree.getChildren(await dbNode());
    const groups = await api.tree.getChildren(customer);
    assert.deepStrictEqual(await labels(groups), ['Fields', 'Indexes']);
    const fields = await api.tree.getChildren(groups[0]);
    assert.strictEqual(String(api.tree.getTreeItem(fields[0]).label), 'CustNum');
    assert.match(String(api.tree.getTreeItem(fields[0]).description), /^integer/);
    const indexes = await api.tree.getChildren(groups[1]);
    const custNum = indexes.find((n) => api.tree.getTreeItem(n).label === 'CustNum')!;
    assert.match(String(api.tree.getTreeItem(custNum).description), /primary unique/);
    const idxFields = await api.tree.getChildren(custNum);
    assert.deepStrictEqual(await labels(idxFields), ['CustNum']);
    await vscode.commands.executeCommand('ablDbManager.clearTableFilter');
  });

  it('shows system tables when toggled', async () => {
    const api = await getApi();
    await vscode.commands.executeCommand('ablDbManager.toggleSystemTables');
    try {
      const tables = await labels(await api.tree.getChildren(await dbNode()));
      assert.ok(tables.includes('_File'));
    } finally {
      await vscode.commands.executeCommand('ablDbManager.toggleSystemTables');
    }
  });

  it('copies a qualified name', async () => {
    const s = (await getApi()).sessions.list()[0];
    const text = await vscode.commands.executeCommand('ablDbManager.copyName', { sessionId: s.id, db: 's2k', table: 'Customer', field: 'Name' });
    assert.strictEqual(text, 'Customer.Name');
    assert.strictEqual(await vscode.env.clipboard.readText(), 'Customer.Name');
  });

  it('disconnects and reconnects a database', async () => {
    const api = await getApi();
    const s = api.sessions.list()[0];
    await vscode.commands.executeCommand('ablDbManager.disconnectDb', { sessionId: s.id, db: 's2k' });
    const children = await api.tree.getChildren(await dbNode());
    assert.strictEqual(children[0].kind, 'message');
    assert.strictEqual(api.tree.getTreeItem(await dbNode()).contextValue, 'db.disconnected');
    const st = (await vscode.commands.executeCommand('ablDbManager.connectDb', { sessionId: s.id, db: 's2k' })) as { connected: boolean };
    assert.strictEqual(st.connected, true);
    const tables = await labels(await api.tree.getChildren(await dbNode()));
    assert.ok(tables.includes('Customer'));
  });
});
