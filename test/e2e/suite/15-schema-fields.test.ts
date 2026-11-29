import * as assert from 'node:assert';
import * as vscode from 'vscode';
import type { SchemaNode } from '../../../src/schema/schemaTree';
import { getApi, waitFor } from './helpers';

type Node<K extends SchemaNode['kind']> = Extract<SchemaNode, { kind: K }>;

async function s2k(): Promise<Node<'db'>> {
  const api = await getApi();
  return waitFor(async () => (await api.tree.getChildren()).find((n): n is Node<'db'> => n.kind === 'db' && n.db.name === 's2k'), 's2k node');
}

async function tables(): Promise<Node<'table'>[]> {
  const api = await getApi();
  return (await api.tree.getChildren(await s2k())).filter((n): n is Node<'table'> => n.kind === 'table');
}

async function fieldsNode(table: string): Promise<Node<'fields'>> {
  const api = await getApi();
  const t = (await tables()).find((x) => x.table.name === table);
  assert.ok(t, `table ${table} in the tree`);
  return (await api.tree.getChildren(t)).find((n): n is Node<'fields'> => n.kind === 'fields')!;
}

describe('Schema and fields (11.6)', () => {
  after(async () => {
    const api = await getApi();
    await vscode.workspace.getConfiguration('ablDbManager.tables').update('types', undefined, vscode.ConfigurationTarget.Global);
    api.tree.setFilter('');
  });

  it('shows the selected table types', async () => {
    const api = await getApi();
    await vscode.commands.executeCommand('ablDbManager.selectTableTypes', { types: ['user', 'sql'] });
    let list = await waitFor(async () => ((await tables()).some((t) => t.table.name === 'SYSTABLES') ? tables() : undefined), 'SQL catalog listed');
    const sys = list.find((t) => t.table.name === 'SYSTABLES')!;
    const item = api.tree.getTreeItem(sys);
    assert.strictEqual(item.contextValue, 'sqltable');
    assert.strictEqual(item.command, undefined, 'no data panel for SQL catalog tables');
    assert.match(String(item.description), /SQL catalog/);
    assert.ok(!list.some((t) => t.table.name === '_File'), 'no metaschema');

    await vscode.commands.executeCommand('ablDbManager.selectTableTypes', { types: ['vst'] });
    list = await waitFor(async () => ((await tables()).some((t) => t.table.name === '_Connect') ? tables() : undefined), 'VST listed');
    assert.ok(list.every((t) => t.table.vst), 'only VSTs');

    // the older toggles edit the same setting
    await vscode.commands.executeCommand('ablDbManager.selectTableTypes', { types: ['user'] });
    await vscode.commands.executeCommand('ablDbManager.toggleSystemTables');
    assert.deepStrictEqual(vscode.workspace.getConfiguration('ablDbManager.tables').get('types'), ['user', 'metaschema', 'vst']);
    await vscode.commands.executeCommand('ablDbManager.toggleSystemTables');
    assert.deepStrictEqual(vscode.workspace.getConfiguration('ablDbManager.tables').get('types'), ['user']);
  });

  it('filters the fields of a table in the tree', async () => {
    const api = await getApi();
    const node = await fieldsNode('Customer');
    await vscode.commands.executeCommand('ablDbManager.filterFields', { sessionId: node.session.id, db: 's2k', table: 'Customer', filter: 'cust, phone' });
    const filtered = await fieldsNode('Customer');
    const item = api.tree.getTreeItem(filtered);
    assert.strictEqual(item.contextValue, 'fields.filtered');
    assert.strictEqual(item.collapsibleState, vscode.TreeItemCollapsibleState.Expanded);
    assert.match(String(item.description), /filter: cust, phone/);
    const fields = (await api.tree.getChildren(filtered)).map((n) => (n.kind === 'field' ? n.field.name : n.kind));
    assert.deepStrictEqual(fields, ['CustNum', 'Phone']);

    await vscode.commands.executeCommand('ablDbManager.filterFields', { sessionId: node.session.id, db: 's2k', table: 'Customer', filter: 'nothing-like-this' });
    const none = await api.tree.getChildren(await fieldsNode('Customer'));
    assert.ok(none[0].kind === 'message' && /No field matches/.test(none[0].text));

    await vscode.commands.executeCommand('ablDbManager.clearFieldFilter', await fieldsNode('Customer'));
    assert.strictEqual(api.tree.getTreeItem(await fieldsNode('Customer')).contextValue, 'fields');
  });

  it('shows the matching fields of a field: table filter', async () => {
    const api = await getApi();
    api.tree.setFilter('field:salesrep');
    const list = await tables();
    assert.ok(list.some((t) => t.table.name === 'Customer'));
    const node = await fieldsNode('Customer');
    const item = api.tree.getTreeItem(node);
    assert.strictEqual(item.collapsibleState, vscode.TreeItemCollapsibleState.Expanded);
    const fields = (await api.tree.getChildren(node)).map((n) => (n.kind === 'field' ? n.field.name : n.kind));
    assert.deepStrictEqual(fields, ['SalesRep']);
    api.tree.setFilter('');
  });
});
