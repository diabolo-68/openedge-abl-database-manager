import * as assert from 'node:assert';
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import type { AblBackend, DatabaseStatus } from '../../../src/backend/backendClient';
import type { MonitorPanel } from '../../../src/monitor/monitorPanel';
import type { SchemaNode } from '../../../src/schema/schemaTree';
import { createTestDb, progresExe } from '../../support/oe';
import { getApi, waitFor } from './helpers';

const ws = process.env.DD_E2E_WORKSPACE!;
const dlc = process.env.DD_E2E_DLC!;
const dbDir = path.join(ws, 'otherdbs');
const pmFile = path.join(ws, '.vscode', 'openedge-workspace-databases.json');
const port = 21000 + Math.floor(Math.random() * 8000);
const bin = (name: string) => path.join(dlc, 'bin', process.platform === 'win32' ? `${name}.bat` : name);
const run = (name: string, args: string[]) =>
  execFileSync(bin(name), args, { cwd: dbDir, env: { ...process.env, DLC: dlc }, stdio: 'ignore', shell: process.platform === 'win32', timeout: 90_000 });

type DbNode = Extract<SchemaNode, { kind: 'db' }>;

async function dbNodes(): Promise<DbNode[]> {
  const api = await getApi();
  return (await api.tree.getChildren()).filter((n): n is DbNode => n.kind === 'db');
}

async function node(label: string): Promise<DbNode> {
  const api = await getApi();
  return waitFor(async () => (await dbNodes()).find((n) => api.tree.getTreeItem(n).label === label), `tree node ${label}`);
}

describe('Databases outside the projects', () => {
  before(() => {
    fs.mkdirSync(dbDir, { recursive: true });
    createTestDb(dlc, dbDir, 'extra');
    createTestDb(dlc, dbDir, 'quick');
    createTestDb(dlc, dbDir, 'sec');
    const p = path.join(dbDir, 'adduser.p');
    fs.writeFileSync(p, 'create sec._User.\nassign sec._User._Userid = "dd" sec._User._Password = encode("s3cret").\nquit.\n');
    execFileSync(progresExe(dlc), ['-b', '-db', path.join(dbDir, 'sec'), '-1', '-p', p], { env: { ...process.env, DLC: dlc } });
    run('proserve', ['extra', '-S', String(port), '-n', '10']);
  });

  after(async () => {
    fs.rmSync(pmFile, { force: true });
    for (const name of ['quick', 'sec']) await vscode.commands.executeCommand('ablDbManager.removeQuickConnection', { name });
    const api = await getApi();
    for (const s of api.sessions.list()) if (s.entry.synthetic) await s.stop();
    try {
      run('proshut', ['extra', '-by']);
    } catch {
      /* already stopped */
    }
  });

  it("shows the Project Manager's workspace databases that no project uses", async () => {
    fs.mkdirSync(path.dirname(pmFile), { recursive: true });
    fs.writeFileSync(
      pmFile,
      JSON.stringify({
        databases: [
          { name: 'extra', path: 'otherdbs/extra', server: 'localhost', port: String(port), dlc: '12.8' },
          { name: 's2k', path: 'db/s2k', dlc: '12.8' }, // used by the e2e-fixture project: not listed twice
        ],
      }),
    );
    const api = await getApi();
    const extra = await node('extra');
    assert.match(String(api.tree.getTreeItem(extra).description), /Workspace databases/);
    const s2k = await node('s2k');
    assert.doesNotMatch(String(api.tree.getTreeItem(s2k).description), /Workspace databases/);
    // browse it like any project database
    const tables = await api.tree.getChildren(extra);
    assert.ok(tables.some((t) => t.kind === 'table' && t.table.name === 'Customer'));
  });

  it('stops the monitor session of a database when the monitor is closed while it starts', async () => {
    const n = await node('extra');
    const session = n.session;
    await session.ensureStarted();
    // capture the dedicated session the monitor starts for a multi-user database
    const original = session.createSideBackend.bind(session);
    let side: AblBackend | undefined;
    session.createSideBackend = async (db: string, purpose: string) => (side = await original(db, purpose));
    try {
      const panel = (await vscode.commands.executeCommand('ablDbManager.monitorDatabase', { sessionId: session.id, db: 'extra' })) as MonitorPanel;
      assert.ok(panel);
      // closed before its session is ready
      const sampling = panel.sample();
      panel.dispose();
      await sampling;
      const started = await waitFor(() => side, 'monitor session started');
      await waitFor(() => started.state === 'stopped' || undefined, 'monitor session stopped');
    } finally {
      session.createSideBackend = original;
    }
  });

  it('stops and starts the server of a workspace database, and reconnects ABL Database Manager', async () => {
    const api = await getApi();
    let n = await node('extra');
    const session = n.session;
    await session.ensureStarted();
    assert.strictEqual(session.database('extra')?.status?.connected, true);
    assert.match(String(api.tree.getTreeItem(n).contextValue), /\.server/, 'start / stop offered');
    const arg = { sessionId: session.id, db: 'extra' };
    assert.strictEqual(await vscode.commands.executeCommand('ablDbManager.databaseServerStatus', arg), 'running');

    assert.strictEqual(await vscode.commands.executeCommand('ablDbManager.stopDatabase', { ...arg, confirm: false }), 'stopped');
    assert.strictEqual(await vscode.commands.executeCommand('ablDbManager.databaseServerStatus', arg), 'stopped');
    assert.strictEqual(session.database('extra')?.status?.connected, false, 'ABL Database Manager disconnected first');
    // stopping a stopped server only says so
    assert.strictEqual(await vscode.commands.executeCommand('ablDbManager.stopDatabase', { ...arg, confirm: false }), 'stopped');

    assert.strictEqual(await vscode.commands.executeCommand('ablDbManager.startDatabase', arg), 'running');
    assert.strictEqual(await vscode.commands.executeCommand('ablDbManager.databaseServerStatus', arg), 'running');
    assert.strictEqual(session.database('extra')?.status?.connected, true, 'reconnected');
    n = await node('extra');
    assert.ok((await api.tree.getChildren(n)).some((x) => x.kind === 'table'));
  });

  it('offers no start / stop for single-user databases', async () => {
    const api = await getApi();
    const s2k = await node('s2k');
    assert.doesNotMatch(String(api.tree.getTreeItem(s2k).contextValue), /\.server/);
    assert.strictEqual(await vscode.commands.executeCommand('ablDbManager.startDatabase', { sessionId: s2k.session.id, db: 's2k' }), undefined);
  });

  it('adds and removes a quick connection', async () => {
    const q = await vscode.commands.executeCommand('ablDbManager.quickConnect', { name: 'quick', connect: `-db ${path.join(dbDir, 'quick')} -1`, target: 'workspace' });
    assert.ok(q);
    const api = await getApi();
    const n = await node('quick');
    assert.match(String(api.tree.getTreeItem(n).description), /Quick connections/);
    assert.match(String(api.tree.getTreeItem(n).contextValue), /\.quick/);
    assert.ok((await api.tree.getChildren(n)).some((t) => t.kind === 'table'));
    await vscode.commands.executeCommand('ablDbManager.removeQuickConnection', { name: 'quick' });
    await waitFor(async () => !(await dbNodes()).some((x) => api.tree.getTreeItem(x).label === 'quick'), 'quick connection removed');
  });

  it('asks for credentials, stores them securely and reconnects', async () => {
    await vscode.commands.executeCommand('ablDbManager.quickConnect', { name: 'sec', connect: `-db ${path.join(dbDir, 'sec')} -1`, target: 'workspace' });
    const api = await getApi();
    let n = await node('sec');
    const sessionId = n.session.id;
    const wrong = (await vscode.commands.executeCommand('ablDbManager.setCredentials', { sessionId, db: 'sec', user: 'dd', password: 'wrong' })) as DatabaseStatus;
    assert.strictEqual(wrong.connected, false);
    n = await node('sec');
    const msg = (await api.tree.getChildren(n))[0];
    assert.ok(msg.kind === 'message' && /User ID and password needed/.test(msg.text));
    const right = (await vscode.commands.executeCommand('ablDbManager.setCredentials', { sessionId, db: 'sec', user: 'dd', password: 's3cret' })) as DatabaseStatus;
    assert.strictEqual(right.connected, true);
    n = await node('sec');
    assert.match(String(api.tree.getTreeItem(n).contextValue), /\.cred/);
    // the password is in no setting and no tooltip
    assert.doesNotMatch(JSON.stringify(vscode.workspace.getConfiguration('ablDbManager').get('connections')), /s3cret/);
    await vscode.commands.executeCommand('ablDbManager.forgetCredentials', { sessionId, db: 'sec' });
    n = await node('sec');
    assert.doesNotMatch(String(api.tree.getTreeItem(n).contextValue), /\.cred/);
  });

  it('restarts a crashed backend with the current credentials, not the ones of its first start', async () => {
    const n = await node('sec');
    const session = n.session;
    // the backend process dies; the next start must use the credentials stored now
    const crashAndRestart = async (): Promise<string> => {
      const pid = session.backendPid;
      assert.ok(pid, 'backend running');
      process.kill(pid);
      await waitFor(() => session.state === 'failed' || undefined, 'backend failed');
      await session.ensureStarted();
      assert.notStrictEqual(session.backendPid, pid, 'a new backend process');
      assert.strictEqual(session.database('sec')?.status?.connected, true);
      return (await session.request<{ userid: string }>('session.info')).userid;
    };
    // the backend first started without credentials (blank user id); now dd / s3cret are stored
    await vscode.commands.executeCommand('ablDbManager.setCredentials', { sessionId: session.id, db: 'sec', user: 'dd', password: 's3cret' });
    assert.strictEqual(await crashAndRestart(), 'dd', 'restarted with the stored credentials');
    // forgotten credentials are not used again by the next start
    await vscode.commands.executeCommand('ablDbManager.forgetCredentials', { sessionId: session.id, db: 'sec' });
    assert.strictEqual(await crashAndRestart(), '', 'restarted without the forgotten password');
  });

  it('checks the connections again', async () => {
    const results = (await vscode.commands.executeCommand('ablDbManager.checkConnections')) as { db: string; connected: boolean }[];
    assert.ok(Array.isArray(results));
  });
});
