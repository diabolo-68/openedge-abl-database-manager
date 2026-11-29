import * as assert from 'node:assert';
import * as vscode from 'vscode';
import type { DbanalysPanel } from '../../../src/dbadmin/dbanalysPanel';
import { getApi, waitFor } from './helpers';

describe('Database analysis (dbanalys)', () => {
  let panel: DbanalysPanel | undefined;
  after(() => panel?.dispose());

  it('analyzes a single-user database ABL Database Manager holds: released during proutil, connected again after', async () => {
    const s = (await getApi()).sessions.list()[0];
    await s.ensureStarted();
    assert.strictEqual(s.database('s2k')?.status?.connected, true);
    const released: (string | undefined)[] = [];
    const sub = s.onDidChange(() => released.push(s.releasedFor('s2k')));
    try {
      panel = (await vscode.commands.executeCommand('ablDbManager.analyzeDatabase', { sessionId: s.id, db: 's2k', confirm: false })) as DbanalysPanel;
    } finally {
      sub.dispose();
    }
    assert.ok(panel, 'report panel');
    assert.ok(released.includes('database analysis'), 'shown as in use by the analysis meanwhile');
    assert.strictEqual(s.database('s2k')?.status?.connected, true, 'connected again');
    assert.strictEqual(s.releasedFor('s2k'), undefined);
    // the real webview asked for the report
    const report = await waitFor(() => panel!.posted.find((m) => m.type === 'report'), 'report sent to the webview');
    assert.ok(report.rows.some((r) => r.table === 'Customer' && r.area === 'Data Area'));
    assert.match(report.raw, /RECORD BLOCK SUMMARY/);
  });

  it('shows the next analysis of the same database in the same panel', async () => {
    const s = (await getApi()).sessions.list()[0];
    const again = await vscode.commands.executeCommand('ablDbManager.analyzeDatabase', { sessionId: s.id, db: 's2k', confirm: false });
    assert.strictEqual(again, panel);
  });
});
