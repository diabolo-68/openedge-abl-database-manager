import * as assert from 'node:assert';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import type { LogPanel } from '../../../src/logs/logPanel';
import type { ToLog } from '../../../src/logs/messages';
import { getApi, waitFor } from './helpers';

const ws = process.env.DD_E2E_WORKSPACE!;

function last<T extends ToLog['type']>(panel: LogPanel, type: T): Extract<ToLog, { type: T }> | undefined {
  return [...panel.posted].reverse().find((m) => m.type === type) as Extract<ToLog, { type: T }> | undefined;
}

describe('Database log viewer', () => {
  let panel: LogPanel;
  let sessionId: string;
  const logFile = path.join(ws, 'db', 's2k.lg');
  const marker = `ABL Database Manager e2e ${Date.now()}`;

  before(async () => {
    const s = (await getApi()).sessions.list()[0];
    await s.ensureStarted(); // the single-user connection writes to s2k.lg
    sessionId = s.id;
  });
  after(() => panel?.dispose());

  it('opens the .lg of a database and shows its entries (from the real webview)', async () => {
    panel = (await vscode.commands.executeCommand('ablDbManager.openDatabaseLog', { sessionId, db: 's2k' })) as LogPanel;
    assert.ok(panel, 'panel opened');
    assert.strictEqual(path.resolve(panel.logFile).toLowerCase(), path.resolve(logFile).toLowerCase());
    const page = await waitFor(() => last(panel, 'page'), 'first page');
    assert.ok(page.total > 0, 'entries loaded');
    const dbs = last(panel, 'databases')!;
    assert.ok(dbs.list.some((d) => d.label.startsWith('s2k')));
  });

  it('follows the lines OpenEdge appends', async () => {
    const before = panel.counts.total;
    fs.appendFileSync(logFile, `[2026/09/03@14:25:31.000+0200] P-1 T-1 W ABL     1: (9999) ${marker}\n`);
    await waitFor(() => panel.counts.total > before || undefined, 'appended entry', 10000);
    assert.strictEqual(last(panel, 'appended')?.added, 1);
  });

  it('filters the entries in the extension and reports an invalid regex', async () => {
    await panel.handle({ type: 'filter', filters: { searchText: marker } });
    const page = last(panel, 'page')!;
    assert.strictEqual(page.filtered, 1);
    assert.strictEqual(page.entries[0].messageNumber, '9999');
    assert.strictEqual(page.entries[0].level, 'warning');
    await panel.handle({ type: 'filter', filters: { searchText: '(', searchRegex: true } });
    assert.ok(last(panel, 'regexError')!.message);
    await panel.handle({ type: 'filter', filters: {} });
    assert.strictEqual(panel.counts.filtered, panel.counts.total);
  });

  it('opens the logfile in an editor at the line of an entry', async () => {
    const line = (await waitFor(() => [...panel.posted].reverse().find((m) => m.type === 'page'), 'page')) as Extract<ToLog, { type: 'page' }>;
    const target = line.entries.at(-1)!.line;
    const editor = await panel.openInEditor(target);
    assert.ok(editor);
    assert.strictEqual(editor.selection.active.line, target - 1);
    assert.match(editor.document.lineAt(target - 1).text, new RegExp(marker));
    await vscode.commands.executeCommand('workbench.action.closeActiveEditor');
  });

  it('keeps valid highlight rules only and ignores files that are not database logs', async () => {
    await panel.handle({ type: 'saveRules', rules: [{ id: 'a', text: 'login', color: '#f00', mode: 'line', enabled: true }, { id: 'b', text: '(', regex: true, color: '#0f0', mode: 'text', enabled: true }] });
    assert.deepStrictEqual(last(panel, 'rules')!.rules.map((r) => r.id), ['a']);
    await panel.handle({ type: 'page', start: Number.NaN });
    assert.ok(last(panel, 'page')!.entries.length > 0, 'an invalid page start shows the first page');
    const file = panel.logFile;
    await panel.handle({ type: 'select', file: path.join(ws, 'openedge-project.json') });
    assert.strictEqual(panel.logFile, file);
  });
});
