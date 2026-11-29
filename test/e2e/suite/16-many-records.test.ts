import * as assert from 'node:assert';
import * as fs from 'node:fs';
import * as vscode from 'vscode';
import type { TablePanel } from '../../../src/data/tablePanel';
import { lastOf, openPanel } from './03-data.test';
import { waitFor } from './helpers';

/** Actions on more records than the record editor shows (runs last: it deletes order lines) */
describe('Many records', () => {
  let panel: TablePanel;
  const edit = () => vscode.workspace.getConfiguration('ablDbManager.edit');

  before(async () => {
    await edit().update('disableTriggers', true, vscode.ConfigurationTarget.Workspace);
    panel = await openPanel('OrderLine');
    await waitFor(() => lastOf(panel, 'result'), 'initial result');
  });

  after(async () => {
    panel?.dispose();
    await edit().update('disableTriggers', undefined, vscode.ConfigurationTarget.Workspace);
  });

  /** rowids of the first n order lines */
  async function rowids(n: number): Promise<string[]> {
    const ids: string[] = [];
    let r = await panel.run('', {}, []);
    ids.push(...r.rows.map((x) => x.r));
    while (ids.length < n && !r.done) {
      const more = await panel.more();
      if (!more) break;
      ids.push(...more.rows.map((x) => x.r));
      r = { ...r, done: more.done };
    }
    assert.ok(ids.length >= n, `at least ${n} order lines`);
    return ids.slice(0, n);
  }

  it('refuses to open more records in the editor than it can show, instead of dropping some', async () => {
    const ids = await rowids(501);
    // a few records open (the editor works for this table)…
    const few = (await vscode.commands.executeCommand('ablDbManager.row.edit', { panelKey: panel.key, rowids: ids.slice(0, 3) })) as { records: unknown[]; dispose(): void };
    assert.strictEqual(few.records.length, 3);
    few.dispose();
    // …more than 500 are refused (error message), none silently dropped
    const many = await vscode.commands.executeCommand('ablDbManager.row.edit', { panelKey: panel.key, rowids: ids });
    assert.strictEqual(many, undefined, 'no editor for 501 records');
  });

  it('backs up every deleted record, also beyond 500', async () => {
    const ids = await rowids(600);
    const r = (await vscode.commands.executeCommand('ablDbManager.row.delete', { panelKey: panel.key, rowids: ids, confirm: false })) as {
      deleted: number;
      backup: string;
    };
    assert.strictEqual(r.deleted, 600);
    assert.ok(r.backup && fs.existsSync(r.backup), 'backup written');
    const backup = JSON.parse(fs.readFileSync(r.backup, 'utf8')) as { records: { rowid: string }[] };
    assert.strictEqual(backup.records.length, 600, 'every deleted record is in the backup');
    assert.deepStrictEqual(new Set(backup.records.map((x) => x.rowid)), new Set(ids));
  });
});
