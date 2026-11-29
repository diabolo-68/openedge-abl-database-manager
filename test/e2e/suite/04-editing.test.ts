import * as assert from 'node:assert';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import type { RecordEditor } from '../../../src/data/recordEditor';
import type { TablePanel } from '../../../src/data/tablePanel';
import type { RecordValues } from '../../../src/query/types';
import { lastOf, openPanel } from './03-data.test';
import { getApi, waitFor } from './helpers';

const ws = process.env.DD_E2E_WORKSPACE!;

describe('Phase 4 — editing data', () => {
  let panel: TablePanel;
  let created = '';
  let cloned = '';

  before(async () => {
    panel = await openPanel('Customer');
    await waitFor(() => lastOf(panel, 'result'), 'initial result');
  });
  after(() => panel?.dispose());

  async function editorFor(command: string, rowids: string[]): Promise<RecordEditor> {
    const editor = (await vscode.commands.executeCommand(command, { panelKey: panel.key, rowids })) as RecordEditor;
    assert.ok(editor, `${command} opened an editor`);
    // the real webview sends "ready" and receives editorInit
    await waitFor(() => editor.posted.find((m) => m.type === 'editorInit'), 'editorInit');
    return editor;
  }

  const record = (rowid: string) => panel.session.request<RecordValues>('query.getRecord', { db: 's2k', table: 'Customer', rowid });

  it('adds a record through the editor and shows it in the grid', async () => {
    const editor = await editorFor('ablDbManager.row.add', []);
    assert.strictEqual(editor.mode, 'create');
    const init = editor.posted.find((m) => m.type === 'editorInit')!;
    assert.ok(init.type === 'editorInit' && init.records[0].values.Country === 'USA', 'initial values');
    const outcome = await editor.save({ CustNum: 99100, Name: 'E2E Customer', Country: 'Switzerland' }, true);
    assert.ok(outcome && outcome.added.length === 1);
    created = outcome.added[0];
    const changed = await waitFor(() => lastOf(panel, 'rowsChanged'), 'rowsChanged');
    assert.strictEqual(changed.added[0].r, created);
  });

  it('edits a record, writes a backup and refreshes the row', async () => {
    const editor = await editorFor('ablDbManager.row.edit', [created]);
    assert.strictEqual(editor.mode, 'edit');
    const outcome = await editor.save({ Name: 'E2E Edited' }, true);
    assert.deepStrictEqual(outcome?.updated, [created]);
    assert.ok(editor.lastBackup && fs.existsSync(editor.lastBackup), 'backup written');
    const backup = JSON.parse(fs.readFileSync(editor.lastBackup!, 'utf8'));
    assert.strictEqual(backup.records[0].values.Name, 'E2E Customer');
    assert.strictEqual((await record(created)).values.Name, 'E2E Edited');
    await waitFor(() => lastOf(panel, 'rowsChanged')?.updated[0]?.r === created, 'row refreshed');
  });

  it('refuses to overwrite a record changed by someone else', async () => {
    const editor = await editorFor('ablDbManager.row.edit', [created]);
    await panel.session.request('crud.save', { db: 's2k', table: 'Customer', rowid: created, values: { Name: 'Changed elsewhere' }, disableTriggers: true });
    const outcome = await editor.save({ Name: 'Mine' }, true);
    assert.strictEqual(outcome, undefined);
    const err = [...editor.posted].reverse().find((m) => m.type === 'error');
    assert.ok(err && err.type === 'error' && /changed by another user/.test(err.message));
    assert.strictEqual((await record(created)).values.Name, 'Changed elsewhere');
    editor.dispose();
  });

  it('clones a record', async () => {
    const editor = await editorFor('ablDbManager.row.clone', [created]);
    const outcome = await editor.save({ CustNum: 99101 }, true);
    assert.ok(outcome && outcome.added.length === 1);
    cloned = outcome.added[0];
    const v = (await record(cloned)).values;
    assert.strictEqual(v.CustNum, 99101);
    assert.strictEqual(v.Country, 'Switzerland');
  });

  it('edits a cell inline', async () => {
    const r = await record(cloned);
    await panel.inlineEdit(cloned, 'City', 'Bern', r.values.City);
    assert.strictEqual((await record(cloned)).values.City, 'Bern');
    await panel.handle({ type: 'inlineEdit', rowid: cloned, key: 'CreditLimit', value: 'abc', original: r.values.CreditLimit });
    assert.match(lastOf(panel, 'error')!.message, /not a number/);
  });

  it('views records read-only', async () => {
    const editor = await editorFor('ablDbManager.row.view', [created, cloned]);
    const init = editor.posted.find((m) => m.type === 'editorInit')!;
    assert.ok(init.type === 'editorInit' && init.readOnly && init.records.length === 2);
    assert.strictEqual(await editor.save({ Name: 'x' }, true), undefined);
    editor.dispose();
  });

  it('deletes records with a backup', async () => {
    const r = (await vscode.commands.executeCommand('ablDbManager.row.delete', { panelKey: panel.key, rowids: [created, cloned], confirm: false })) as {
      deleted: number;
      backup: string;
    };
    assert.strictEqual(r.deleted, 2);
    assert.ok(fs.existsSync(r.backup));
    assert.deepStrictEqual(lastOf(panel, 'rowsChanged')?.removed, [created, cloned]);
    const n = await panel.session.request<{ count: number }>('query.count', { db: 's2k', table: 'Customer', where: 'CustNum >= 99100' });
    assert.strictEqual(n.count, 0);
  });

  it('blocks changes on a read-only (-RO) profile', async () => {
    const api = await getApi();
    const s = api.sessions.list()[0];
    panel.dispose();
    fs.writeFileSync(path.join(ws, '.vscode', 'profile.json'), JSON.stringify({ profile: 'readonly' }));
    await waitFor(() => s.project?.activeProfile === 'readonly', 'readonly profile');
    try {
      const ro = await openPanel('Customer');
      await waitFor(() => lastOf(ro, 'init'), 'init');
      assert.strictEqual(ro.isReadOnly, true);
      assert.strictEqual(lastOf(ro, 'init')!.readOnly, true);
      assert.strictEqual(await vscode.commands.executeCommand('ablDbManager.row.add', { panelKey: ro.key, rowids: [] }), undefined);
      const err = (await s.request('crud.save', { db: 's2k', table: 'Customer', values: { CustNum: 99200 } }).catch((e) => e)) as Error;
      assert.match(err.message, /read-only/);
      ro.dispose();
    } finally {
      fs.writeFileSync(path.join(ws, '.vscode', 'profile.json'), JSON.stringify({ profile: 'default' }));
      await waitFor(() => s.project?.activeProfile === 'default', 'default profile');
    }
  });
});
