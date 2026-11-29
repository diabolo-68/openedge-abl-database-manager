import * as assert from 'node:assert';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { getApi, waitFor } from './helpers';

const ws = process.env.DD_E2E_WORKSPACE!;

describe('Phase 1 — configuration & backend lifecycle', () => {
  it('discovers the project from openedge-project.json', async () => {
    const api = await getApi();
    const entries = api.projects.list();
    assert.strictEqual(entries.length, 1);
    assert.strictEqual(entries[0].project?.name, 'e2e-fixture');
    assert.strictEqual(entries[0].project?.activeProfile, 'default');
  });

  it('resolves the runtime from abl.configuration.runtimes', async () => {
    const api = await getApi();
    const s = api.sessions.list()[0];
    assert.strictEqual(path.resolve(s.dlc!), path.resolve(process.env.DD_E2E_DLC!));
  });

  it('starts the backend and connects the project databases', async () => {
    const api = await getApi();
    const s = api.sessions.list()[0];
    await s.ensureStarted();
    assert.strictEqual(s.state, 'ready');
    const db = s.database('s2k');
    assert.strictEqual(db?.status?.connected, true);
    assert.strictEqual(s.isReadOnly('s2k'), false);
    assert.match(api.statusBar.text, /1\/1/);
  });

  it('restarts through the command', async () => {
    const api = await getApi();
    const s = api.sessions.list()[0];
    await vscode.commands.executeCommand('ablDbManager.restartBackend', s.id);
    assert.strictEqual(s.state, 'ready');
    const info = await s.request<{ databases: { name: string }[] }>('session.info');
    assert.ok(info.databases.some((d) => d.name === 's2k'));
  });

  it('follows a profile switch (.vscode/profile.json) and restarts the backend', async () => {
    const api = await getApi();
    const s = api.sessions.list()[0];
    fs.mkdirSync(path.join(ws, '.vscode'), { recursive: true });
    fs.writeFileSync(path.join(ws, '.vscode', 'profile.json'), JSON.stringify({ profile: 'readonly' }));
    await waitFor(() => s.project?.activeProfile === 'readonly', 'profile switch');
    await s.ensureStarted();
    assert.strictEqual(s.isReadOnly('s2k'), true);
    assert.strictEqual(s.database('s2k')?.status?.readOnly, true);
    // back to default
    fs.rmSync(path.join(ws, '.vscode', 'profile.json'));
    fs.writeFileSync(path.join(ws, '.vscode', 'profile.json'), JSON.stringify({ profile: 'default' }));
    await waitFor(() => s.project?.activeProfile === 'default', 'profile switch back');
    await s.ensureStarted();
    assert.strictEqual(s.isReadOnly('s2k'), false);
  });
});
