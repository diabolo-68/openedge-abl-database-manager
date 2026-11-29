import * as assert from 'node:assert';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import type { SchemaNode } from '../../../src/schema/schemaTree';
import { getApi, waitFor } from './helpers';

const ws = process.env.DD_E2E_WORKSPACE!;
const other = path.join(ws, 'other-project');

type DbNode = Extract<SchemaNode, { kind: 'db' }>;

describe('Several projects using the same databases', () => {
  before(async () => {
    // a second project that uses the same s2k database (other relative path) and one of its own
    fs.mkdirSync(other, { recursive: true });
    fs.writeFileSync(
      path.join(other, 'openedge-project.json'),
      JSON.stringify({
        name: 'other-project',
        oeversion: '12.8',
        dbConnections: [
          { name: 'sports', connect: '-db ../db/s2k -1' },
          { name: 'own', connect: '-db db/own -1' },
        ],
      }),
    );
    const api = await getApi();
    await waitFor(() => api.sessions.list().length === 2, 'second project discovered');
  });

  after(async () => {
    fs.rmSync(other, { recursive: true, force: true });
    const api = await getApi();
    await waitFor(() => api.sessions.list().length === 1, 'second project removed');
    await vscode.workspace.getConfiguration('ablDbManager.tree').update('groupBy', undefined, vscode.ConfigurationTarget.Workspace);
  });

  it('lists each database once, sorted by name, with the projects that use it', async () => {
    const api = await getApi();
    await api.sessions.list().find((s) => s.label === 'e2e-fixture')!.ensureStarted();
    const roots = (await api.tree.getChildren()).filter((n): n is DbNode => n.kind === 'db');
    const items = roots.map((n) => api.tree.getTreeItem(n));
    assert.deepStrictEqual(
      items.map((i) => i.label),
      ['own', 's2k'],
    );
    const shared = roots[1];
    assert.deepStrictEqual(
      shared.dbGroup!.members.map((m) => m.project),
      ['e2e-fixture', 'other-project'],
    );
    assert.match(String(items[1].description), /^e2e-fixture, other-project/);
    assert.match(String((items[1].tooltip as vscode.MarkdownString).value), /other-project as \*\*sports\*\*/);
    // browsed through the project whose backend has the database connected
    assert.strictEqual(shared.session.label, 'e2e-fixture');
    assert.strictEqual(items[1].contextValue, 'db.connected');
    const tables = await api.tree.getChildren(shared);
    assert.ok(tables.some((t) => t.kind === 'table' && t.table.name === 'Customer'));
  });

  it('can still be organised per project', async () => {
    const api = await getApi();
    await vscode.workspace.getConfiguration('ablDbManager.tree').update('groupBy', 'project', vscode.ConfigurationTarget.Workspace);
    const roots = await api.tree.getChildren();
    assert.deepStrictEqual(
      roots.map((n) => n.kind),
      ['project', 'project'],
    );
  });
});
