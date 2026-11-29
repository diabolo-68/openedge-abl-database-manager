import * as assert from 'node:assert';
import * as vscode from 'vscode';
import { getApi } from './helpers';

describe('Phase 0 — activation', () => {
  it('activates on a workspace containing openedge-project.json', async () => {
    const api = await getApi();
    assert.ok(api.version.length > 0);
  });

  it('registers its commands', async () => {
    const all = await vscode.commands.getCommands(true);
    for (const cmd of ['ablDbManager.showLog', 'ablDbManager.restartBackend']) {
      assert.ok(all.includes(cmd), `${cmd} not registered`);
    }
  });
});
