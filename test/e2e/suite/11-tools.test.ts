import * as assert from 'node:assert';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import type { ToolLaunch } from '../../../src/commands/toolCommands';
import { getApi, waitFor } from './helpers';

const dlc = process.env.DD_E2E_DLC!;

describe('Data Dictionary, Data Administration and Procedure Editor', () => {
  let sessionId: string;

  before(async () => {
    const s = (await getApi()).sessions.list()[0];
    await s.ensureStarted();
    sessionId = s.id;
  });

  after(async () => {
    await vscode.workspace.getConfiguration('ablDbManager.tools').update('mode', undefined, vscode.ConfigurationTarget.Workspace);
  });

  it('plans the right executable for this machine', async () => {
    const r = (await vscode.commands.executeCommand('ablDbManager.openDataDictionary', { sessionId, db: 's2k', launch: false })) as ToolLaunch;
    const prowin = path.join(dlc, 'bin', 'prowin.exe');
    if (process.platform === 'win32' && !vscode.env.remoteName && fs.existsSync(prowin)) {
      assert.strictEqual(r.plan.ui, 'gui');
      assert.strictEqual(path.resolve(r.plan.executable), path.resolve(prowin));
    } else {
      assert.strictEqual(r.plan.ui, 'terminal');
      assert.match(r.plan.executable, /_progres(\.exe)?$/);
    }
    assert.ok(r.plan.args.some((a) => a.endsWith('ddTool.p')));
  });

  for (const [command, procedure] of [
    ['ablDbManager.openDataAdministration', '_admin.p'],
    ['ablDbManager.openProcedureEditor', '_edit.p'],
  ]) {
    it(`${command} is registered and plans a launch`, async () => {
      const r = (await vscode.commands.executeCommand(command, { sessionId, db: 's2k', launch: false })) as ToolLaunch;
      assert.ok(r.plan.executable.length > 0, procedure);
    });
  }

  it('runs the character version in a terminal and releases the single-user database meanwhile', async () => {
    await vscode.workspace.getConfiguration('ablDbManager.tools').update('mode', 'terminal', vscode.ConfigurationTarget.Workspace);
    const api = await getApi();
    const s = api.sessions.get(sessionId)!;
    assert.strictEqual(s.database('s2k')?.status?.connected, true);
    const r = (await vscode.commands.executeCommand('ablDbManager.openDataDictionary', { sessionId, db: 's2k', confirm: false })) as ToolLaunch;
    assert.ok(r.terminal, 'terminal created');
    assert.strictEqual(r.terminal!.name, 'Data Dictionary · s2k');
    assert.deepStrictEqual(r.released, ['s2k']);
    assert.strictEqual(s.database('s2k')?.status?.connected, false, 's2k released by the backend');
    assert.strictEqual(s.releasedFor('s2k'), 'Data Dictionary');
    const dbNode = (await api.tree.getChildren()).find((n) => n.kind === 'db')!;
    assert.strictEqual(api.tree.getTreeItem(dbNode).description, 'in use by the Data Dictionary');
    assert.ok(await r.terminal!.processId, 'the tool process runs');
    // closing the tool reconnects the database
    r.terminal!.dispose();
    await r.done;
    await waitFor(() => s.database('s2k')?.status?.connected, 's2k reconnected');
    assert.strictEqual(s.releasedFor('s2k'), undefined);
    const info = await s.request<{ databases: { name: string }[] }>('session.info');
    assert.ok(info.databases.some((d) => d.name === 's2k'));
  });
});
