import * as assert from 'node:assert';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import type { TablePanel } from '../../../src/data/tablePanel';
import type { ExportResult, ImportReport } from '../../../src/export/exportService';
import { lastOf, openPanel } from './03-data.test';
import { getApi, waitFor } from './helpers';

const ws = process.env.DD_E2E_WORKSPACE!;
const out = (f: string) => path.join(ws, 'dump', f);

describe('Phase 5 — export, dump & load', () => {
  let panel: TablePanel;

  before(async () => {
    panel = await openPanel('Customer');
    await waitFor(() => lastOf(panel, 'result'), 'result');
  });
  after(() => panel?.dispose());

  it('exports the current query to CSV', async () => {
    await panel.run('country = "USA"', {}, [{ field: 'Name', desc: false }]);
    const r = (await vscode.commands.executeCommand('ablDbManager.exportData', { panelKey: panel.key, format: 'csv', file: out('usa.csv') })) as ExportResult;
    const n = await panel.session.request<{ count: number }>('query.count', { db: 's2k', table: 'Customer', where: 'country = "USA"' });
    assert.strictEqual(r.records, n.count);
    const lines = fs.readFileSync(out('usa.csv'), 'utf8').trim().split(/\r\n/);
    assert.strictEqual(lines.length, n.count + 1);
    assert.match(lines[0], /^CustNum,Country,Name/);
  });

  it('exports selected records to Excel and JSON', async () => {
    const res = lastOf(panel, 'result')!;
    const rowids = res.rows.slice(0, 3).map((r) => r.r);
    const x = (await vscode.commands.executeCommand('ablDbManager.exportData', { panelKey: panel.key, rowids, format: 'xlsx', file: out('sel.xlsx') })) as ExportResult;
    assert.strictEqual(x.records, 3);
    assert.strictEqual(fs.readFileSync(out('sel.xlsx')).readUInt32LE(0), 0x04034b50);
    const j = (await vscode.commands.executeCommand('ablDbManager.exportData', { panelKey: panel.key, rowids, format: 'json', file: out('sel.json') })) as ExportResult;
    assert.strictEqual(JSON.parse(fs.readFileSync(out('sel.json'), 'utf8')).length, 3);
    assert.strictEqual(j.records, 3);
  });

  it('dumps the query in .d format and the definitions as .df', async () => {
    const d = (await vscode.commands.executeCommand('ablDbManager.exportData', { panelKey: panel.key, format: 'd', file: out('customer.d') })) as ExportResult;
    assert.ok(d.records > 0);
    assert.strictEqual(fs.readFileSync(out('customer.d'), 'utf8').trim().split(/\r?\n/).length, d.records);
    const s = (await getApi()).sessions.list()[0];
    const df = (await vscode.commands.executeCommand('ablDbManager.dumpDf', { sessionId: s.id, db: 's2k', tables: 'Customer', file: out('customer.df') })) as string;
    assert.match(fs.readFileSync(df, 'utf8'), /ADD TABLE "Customer"/);
  });

  it('checks a CSV file without loading it', async () => {
    fs.writeFileSync(out('new.csv'), 'CustNum,Name,Country,CreditLimit\n99700,Import A,Switzerland,1000\n99701,Import B,Switzerland,abc\n');
    const r = (await vscode.commands.executeCommand('ablDbManager.importData', { panelKey: panel.key, file: out('new.csv'), mode: 'check', disableTriggers: true })) as ImportReport;
    assert.strictEqual(r.dryRun, true);
    assert.strictEqual(r.loaded, 1);
    assert.strictEqual(r.problems.length, 1);
    assert.match(r.problems[0].message, /CreditLimit/);
    const n = await panel.session.request<{ count: number }>('query.count', { db: 's2k', table: 'Customer', where: 'CustNum >= 99700' });
    assert.strictEqual(n.count, 0);
  });

  it('loads a CSV file and shows the new records', async () => {
    fs.writeFileSync(out('new.csv'), 'CustNum,Name,Country\n99700,Import A,Switzerland\n99701,Import B,Switzerland\n');
    const r = (await vscode.commands.executeCommand('ablDbManager.importData', { panelKey: panel.key, file: out('new.csv'), mode: 'load', disableTriggers: true })) as ImportReport;
    assert.strictEqual(r.loaded, 2);
    assert.strictEqual(lastOf(panel, 'rowsChanged')?.added.length, 2);
  });

  it('round-trips a .d dump', async () => {
    await panel.run('CustNum >= 99700', {}, []);
    const d = (await vscode.commands.executeCommand('ablDbManager.exportData', { panelKey: panel.key, format: 'd', file: out('imported.d') })) as ExportResult;
    assert.strictEqual(d.records, 2);
    const rowids = lastOf(panel, 'result')!.rows.map((x) => x.r);
    await vscode.commands.executeCommand('ablDbManager.row.delete', { panelKey: panel.key, rowids, confirm: false });
    const r = (await vscode.commands.executeCommand('ablDbManager.importData', { panelKey: panel.key, file: out('imported.d'), mode: 'load', disableTriggers: true })) as ImportReport;
    assert.strictEqual(r.loaded, 2);
    const back = await panel.run('CustNum >= 99700', {}, []);
    assert.strictEqual(back.rows.length, 2);
    await vscode.commands.executeCommand('ablDbManager.row.delete', { panelKey: panel.key, rowids: back.rows.map((x) => x.r), confirm: false });
  });
});
