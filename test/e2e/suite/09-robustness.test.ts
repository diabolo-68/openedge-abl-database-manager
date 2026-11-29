import * as assert from 'node:assert';
import * as fs from 'node:fs';
import * as vscode from 'vscode';
import type { TablePanel } from '../../../src/data/tablePanel';
import type { OpenQueryResult } from '../../../src/query/types';
import type { SchemaNode } from '../../../src/schema/schemaTree';
import { lastOf, openPanel } from './03-data.test';
import { EXTENSION_ID, getApi, waitFor } from './helpers';

describe('Phase 9 — robustness & multi-environment', () => {
  it('reports an Open Table failure as an ABL Database Manager error instead of rejecting the command', async () => {
    const r = await vscode.commands.executeCommand('ablDbManager.openTable', { sessionId: 'no-such-project', db: 's2k', table: 'Customer' });
    assert.strictEqual(r, undefined);
  });

  it('ignores row actions from the webview that are not ABL Database Manager row actions', async () => {
    const panel = await openPanel('Customer');
    try {
      await waitFor(() => lastOf(panel, 'result'), 'result');
      await panel.handle({ type: 'action', action: 'bogus' as never, rowids: [] });
      assert.match(lastOf(panel, 'error')!.message, /unknown action bogus/);
    } finally {
      panel.dispose();
    }
  });

  it('shows the sequences of a database and edits one', async () => {
    const api = await getApi();
    await vscode.commands.executeCommand('ablDbManager.clearTableFilter');
    const db = (await api.tree.getChildren()).find((n) => n.kind === 'db')!;
    const children = await api.tree.getChildren(db);
    const seqNode = children.find((n) => n.kind === 'sequences')!;
    assert.strictEqual(children[children.length - 1], seqNode, 'Sequences after the tables');
    const seqs = await api.tree.getChildren(seqNode);
    const next = seqs.find((n) => n.kind === 'sequence' && n.sequence.name === 'NextInvNum') as Extract<SchemaNode, { kind: 'sequence' }>;
    assert.ok(next);
    const before = next.sequence.current!;
    const after = await vscode.commands.executeCommand('ablDbManager.editSequence', { sessionId: next.session.id, db: 's2k', name: 'NextInvNum', value: before + 7 });
    assert.strictEqual(after, before + 7);
    await vscode.commands.executeCommand('ablDbManager.editSequence', { sessionId: next.session.id, db: 's2k', name: 'NextInvNum', value: before });
  });

  it('refuses to set a tenant on a database that is not multi-tenant', async () => {
    const s = (await getApi()).sessions.list()[0];
    const r = await vscode.commands.executeCommand('ablDbManager.setTenant', { sessionId: s.id, db: 's2k', tenant: 'x' });
    assert.strictEqual(r, undefined);
  });

  it('opens a BLOB in a VS Code editor (image preview for pictures)', async () => {
    const s = (await getApi()).sessions.list()[0];
    const items = await s.request<OpenQueryResult>('query.open', { db: 's2k', table: 'Item', batchSize: 100 });
    let file: string | undefined;
    for (const row of items.rows) {
      const lob = await s.request<{ size: number }>('query.getLob', { db: 's2k', table: 'Item', rowid: row.r, field: 'ItemImage' });
      if (lob.size > 0) {
        file = (await vscode.commands.executeCommand('ablDbManager.openLob', { sessionId: s.id, db: 's2k', table: 'Item', rowid: row.r, field: 'ItemImage', show: false })) as string;
        assert.strictEqual(fs.statSync(file).size, lob.size);
        break;
      }
    }
    if (!file) {
      // no picture in this database: an unknown LOB is reported, nothing is written
      const r = await vscode.commands.executeCommand('ablDbManager.openLob', { sessionId: s.id, db: 's2k', table: 'Item', rowid: items.rows[0].r, field: 'ItemImage', show: false });
      assert.strictEqual(r, undefined);
    }
  });

  it('stops loading at ablDbManager.query.maxLoadedRows', async () => {
    const cfg = vscode.workspace.getConfiguration('ablDbManager.query');
    await cfg.update('maxLoadedRows', 50, vscode.ConfigurationTarget.Workspace);
    await cfg.update('batchSize', 20, vscode.ConfigurationTarget.Workspace);
    let panel: TablePanel | undefined;
    try {
      panel = await openPanel('OrderLine');
      await waitFor(() => lastOf(panel!, 'result'), 'result');
      await panel.run('', {}, []);
      for (let i = 0; i < 5; i++) await panel.more();
      assert.ok(panel.loadedRows >= 50 && panel.loadedRows < 80, `loaded ${panel.loadedRows}`);
      assert.match([...panel.posted].reverse().find((m) => m.type === 'info')!.type === 'info' ? (([...panel.posted].reverse().find((m) => m.type === 'info') as { message: string }).message) : '', /maxLoadedRows/);
    } finally {
      panel?.dispose();
      await cfg.update('maxLoadedRows', undefined, vscode.ConfigurationTarget.Workspace);
      await cfg.update('batchSize', undefined, vscode.ConfigurationTarget.Workspace);
    }
  });

  it('contributes a getting-started walkthrough', () => {
    const ext = vscode.extensions.getExtension(EXTENSION_ID)!;
    const w = ext.packageJSON.contributes.walkthroughs[0];
    assert.strictEqual(w.steps.length, 4);
    for (const step of w.steps) assert.ok(fs.existsSync(vscode.Uri.joinPath(ext.extensionUri, step.media.markdown).fsPath), step.media.markdown);
  });

  it('recovers from a killed backend on the next request', async () => {
    const s = (await getApi()).sessions.list()[0];
    const b = await s.ensureStarted();
    b.kill();
    const info = await s.request<{ databases: unknown[] }>('session.info');
    assert.ok(info.databases.length > 0);
  });
});
