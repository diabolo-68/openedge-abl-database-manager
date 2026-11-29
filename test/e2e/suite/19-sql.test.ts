import * as assert from 'node:assert';
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import type { SqlStatementOutcome } from '../../../src/sql/messages';
import type { SqlRowsResult } from '../../../src/sql/sqlEngine';
import { createTestDb } from '../../support/oe';
import { getApi, waitFor } from './helpers';

const ws = process.env.DD_E2E_WORKSPACE!;
const dlc = process.env.DD_E2E_DLC!;
const dbDir = path.join(ws, 'sqldbs');
const port = 21000 + Math.floor(Math.random() * 8000);
const bin = (name: string) => path.join(dlc, 'bin', process.platform === 'win32' ? `${name}.bat` : name);
const run = (name: string, args: string[]) =>
  execFileSync(bin(name), args, { cwd: dbDir, env: { ...process.env, DLC: dlc }, stdio: 'ignore', shell: process.platform === 'win32', timeout: 90_000 });

describe('SQL workbench (OpenEdge SQL through JDBC)', () => {
  let sessionId: string;
  const db = 'sqldb';
  const cfg = () => vscode.workspace.getConfiguration('ablDbManager.sql');
  const ref = () => ({ sessionId, db });

  before(async function () {
    this.timeout(180_000);
    fs.mkdirSync(dbDir, { recursive: true });
    createTestDb(dlc, dbDir, db);
    run('proserve', [db, '-S', String(port), '-n', '10']);
    await vscode.commands.executeCommand('ablDbManager.quickConnect', { name: db, connect: `-db ${path.join(dbDir, db)} -H localhost -S ${port}`, target: 'workspace' });
    const api = await getApi();
    const s = await waitFor(() => api.sessions.list().find((x) => x.database(db)), 'session of the quick connection');
    sessionId = s.id;
  });

  after(async function () {
    this.timeout(120_000);
    const api = await getApi();
    await api.sql.connections.disconnectAll();
    for (const p of [...api.sql.panels.values()]) p.dispose();
    await cfg().update('maxRows', undefined, vscode.ConfigurationTarget.Workspace);
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    await vscode.commands.executeCommand('ablDbManager.removeQuickConnection', { name: db });
    for (const s of api.sessions.list()) if (s.entry.synthetic) await s.stop();
    try {
      run('proshut', [db, '-by']);
    } catch {
      /* already stopped */
    }
  });

  const newQuery = async (text?: string): Promise<vscode.TextDocument> => {
    const doc = (await vscode.commands.executeCommand('ablDbManager.sql.newQuery', { ...ref(), table: 'Customer' })) as vscode.TextDocument;
    assert.ok(doc, 'new query editor');
    if (text !== undefined) {
      const editor = await vscode.window.showTextDocument(doc);
      await editor.edit((e) => e.replace(new vscode.Range(doc.positionAt(0), doc.positionAt(doc.getText().length)), text));
    }
    return doc;
  };
  const runAt = async (doc: vscode.TextDocument, needle: string, parameters?: Record<string, string>) =>
    (await vscode.commands.executeCommand('ablDbManager.sql.run', { uri: doc.uri.toString(), offset: doc.getText().indexOf(needle), parameters })) as SqlStatementOutcome[];

  it('opens a SQL editor on a table, bound to its database by a -- @db line', async () => {
    const doc = await newQuery();
    assert.strictEqual(doc.languageId, 'sql');
    // the fields in schema order
    assert.match(doc.getText(), /^-- @db sqldb\nSELECT TOP 100\n {2}"CustNum",\n {2}"Country",[\s\S]*\nFROM PUB\."Customer";\n$/);
    const api = await getApi();
    assert.strictEqual(api.sql.targetOf(doc)?.db, db);
  });

  it('runs the statement under the cursor and shows its rows in the results panel (real webview)', async () => {
    const doc = await newQuery();
    const outcomes = await runAt(doc, 'SELECT');
    assert.strictEqual(outcomes.length, 1);
    const r = outcomes[0].result as SqlRowsResult;
    assert.strictEqual(r.kind, 'rows', outcomes[0].error?.message);
    assert.strictEqual(r.rows.length, 100);
    assert.strictEqual(r.columns[0].name, 'CustNum');
    const api = await getApi();
    const panel = api.sql.panels.get(`${sessionId}|${db}`.toLowerCase())!;
    assert.ok(panel, 'results panel');
    await waitFor(() => panel.posted.some((m) => m.type === 'outcome'), 'outcome posted');
    const c = api.sql.connections.find(sessionId, db)!;
    assert.match(c.target.url, new RegExp(`:${port};databaseName=sqldb$`));
    // the statement is in the history
    assert.match(api.sql.history.entries()[0].sql, /SELECT TOP 100/);
    assert.strictEqual(api.sql.history.entries()[0].ok, true);
  });

  it('fetches more rows and exports them', async () => {
    await cfg().update('maxRows', 500, vscode.ConfigurationTarget.Workspace);
    const doc = await newQuery('SELECT "CustNum", "Name" FROM "Customer" ORDER BY "CustNum";');
    const r = (await runAt(doc, 'SELECT'))[0].result as SqlRowsResult;
    assert.strictEqual(r.rows.length, 500);
    assert.strictEqual(r.more, true);
    const api = await getApi();
    const panel = api.sql.panels.get(`${sessionId}|${db}`.toLowerCase())!;
    while (await panel.fetchMore(0));
    assert.strictEqual((panel.outcomes[0].result as SqlRowsResult).rows.length, 1117);
    const file = path.join(ws, 'dump', 'sql.csv');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    assert.strictEqual(await panel.exportResult(0, 'csv', file), file);
    const lines = fs.readFileSync(file, 'utf8').trim().split(/\r?\n/);
    assert.strictEqual(lines[0], 'CustNum,Name');
    assert.strictEqual(lines.length, 1118);
    await cfg().update('maxRows', undefined, vscode.ConfigurationTarget.Workspace);
  });

  it('runs a script with :name parameters in a transaction, then rolls it back', async () => {
    const api = await getApi();
    const c = api.sql.connections.find(sessionId, db)!;
    await vscode.commands.executeCommand('ablDbManager.sql.setAutoCommit', { ...ref(), value: false });
    assert.strictEqual(c.autoCommit, false);
    const doc = await newQuery(`-- @db sqldb
UPDATE PUB."Customer" SET "Name" = :name WHERE "CustNum" = (SELECT MIN("CustNum") FROM PUB."Customer");
SELECT "Name" FROM PUB."Customer" WHERE "Name" = :name;`);
    const outcomes = (await vscode.commands.executeCommand('ablDbManager.sql.runAll', { uri: doc.uri.toString(), parameters: { name: 'SQL e2e' } })) as SqlStatementOutcome[];
    assert.deepStrictEqual(
      outcomes.map((o) => o.error?.message ?? o.result!.kind),
      ['count', 'rows'],
    );
    assert.strictEqual((outcomes[1].result as SqlRowsResult).rows.length, 1);
    assert.strictEqual(c.inTransaction, true, 'transaction open');
    await vscode.commands.executeCommand('ablDbManager.sql.rollback', ref());
    assert.strictEqual(c.inTransaction, false);
    const again = (await vscode.commands.executeCommand('ablDbManager.sql.run', { uri: doc.uri.toString(), offset: doc.getText().lastIndexOf('SELECT "Name"'), parameters: { name: 'SQL e2e' } })) as SqlStatementOutcome[];
    assert.strictEqual((again[0].result as SqlRowsResult).rows.length, 0, 'rolled back');
    await vscode.commands.executeCommand('ablDbManager.sql.setAutoCommit', { ...ref(), value: true });
  });

  it('reports a SQL error with a hint, and stops the script there', async () => {
    const doc = await newQuery('SELECT * FROM PUB."NoSuchTable";\nSELECT 1 FROM PUB."Customer";');
    const outcomes = (await vscode.commands.executeCommand('ablDbManager.sql.runAll', { uri: doc.uri.toString() })) as SqlStatementOutcome[];
    assert.strictEqual(outcomes.length, 1, 'stopped at the error');
    assert.match(outcomes[0].error!.message, /NOSUCHTABLE|cannot be found/i);
    assert.doesNotMatch(outcomes[0].error!.message, /DataDirect/);
    const api = await getApi();
    assert.strictEqual(api.sql.history.entries()[0].ok, false);
  });

  it('plans the SQL Explorer on the SQL broker', async () => {
    const r = (await vscode.commands.executeCommand('ablDbManager.sql.openSqlExplorer', { ...ref(), launch: false })) as { plan: { executable: string; args: string[] } };
    assert.match(r.plan.executable, /sqlexp(\.bat)?$|\/usr\/bin\/env$/);
    assert.ok(r.plan.args.includes(String(port)));
  });

  it('explains a database without a SQL broker', async () => {
    const api = await getApi();
    const s2k = api.sessions.list().find((s) => s.database('s2k'))!;
    const doc = await vscode.workspace.openTextDocument({ language: 'sql', content: '-- @db s2k\nSELECT 1 FROM PUB."Customer";' });
    await api.sql.setTarget(doc.uri.toString(), { sessionId: s2k.id, db: 's2k' });
    const r = await vscode.commands.executeCommand('ablDbManager.sql.run', { uri: doc.uri.toString(), offset: 12 });
    assert.strictEqual(r, undefined, 'refused with a message');
    assert.strictEqual(api.sql.connections.find(s2k.id, 's2k'), undefined);
  });

  it('manages queries in the SQL Queries view: new, folder, rename, duplicate, move, run, delete', async () => {
    const api = await getApi();
    const tree = api.sqlQueries;
    const root = tree.getChildren().find((n) => n.kind === 'root' && n.root === 'workspace')!;
    assert.ok(root && root.kind === 'root');
    // (the drive letter of VS Code's workspace folder is lower case on Windows)
    const norm = (p: string) => (process.platform === 'win32' ? p.toLowerCase() : p);
    assert.strictEqual(norm(root.dir), norm(path.join(ws, '.vscode', 'sql')), 'default folder of the workspace queries');
    const file = (await vscode.commands.executeCommand('ablDbManager.sql.queries.new', root, { name: 'Top: customers', target: ref() })) as string;
    assert.strictEqual(path.basename(file), 'Top- customers.sql');
    assert.match(fs.readFileSync(file, 'utf8'), /^-- @db sqldb\nSELECT TOP 100/);
    const folder = (await vscode.commands.executeCommand('ablDbManager.sql.queries.newFolder', root, { name: 'reports' })) as string;
    const files = () => tree.getChildren(root).map((n) => (n.kind === 'file' ? path.basename(n.file) : n.kind === 'folder' ? `${path.basename(n.dir)}/` : n.kind));
    assert.deepStrictEqual(files(), ['reports/', 'Top- customers.sql']);
    const node = tree.getChildren(root).find((n) => n.kind === 'file')!;
    const renamed = (await vscode.commands.executeCommand('ablDbManager.sql.queries.rename', node, { name: 'top customers' })) as string;
    assert.strictEqual(path.basename(renamed), 'top customers.sql');
    const copy = (await vscode.commands.executeCommand('ablDbManager.sql.queries.duplicate', { kind: 'file', root: 'workspace', file: renamed })) as string;
    assert.strictEqual(path.basename(copy), 'top customers copy.sql');
    // drag the copy into the folder
    const data = new vscode.DataTransfer();
    tree.handleDrag([{ kind: 'file', root: 'workspace', file: copy }], data);
    await tree.handleDrop({ kind: 'folder', root: 'workspace', dir: folder }, data);
    assert.ok(fs.existsSync(path.join(folder, 'top customers copy.sql')));
    assert.deepStrictEqual(files(), ['reports/', 'top customers.sql']);
    // run it from the tree
    const outcomes = (await vscode.commands.executeCommand('ablDbManager.sql.queries.run', { kind: 'file', root: 'workspace', file: renamed })) as SqlStatementOutcome[];
    assert.strictEqual((outcomes[0].result as SqlRowsResult).rows.length, 100, outcomes[0].error?.message);
    // personal queries live in the global storage
    const mine = tree.getChildren().find((n) => n.kind === 'root' && n.root === 'personal')!;
    const personal = (await vscode.commands.executeCommand('ablDbManager.sql.queries.new', mine, { name: 'scratch', target: null })) as string;
    assert.match(fs.readFileSync(personal, 'utf8'), /^SELECT TOP 100/);
    assert.ok(!personal.startsWith(ws), 'outside the workspace');
    for (const p of [personal, folder, renamed]) {
      const n = fs.statSync(p).isDirectory() ? { kind: 'folder' as const, root: 'workspace' as const, dir: p } : { kind: 'file' as const, root: 'workspace' as const, file: p };
      assert.strictEqual(await vscode.commands.executeCommand('ablDbManager.sql.queries.delete', n, { confirm: false }), true);
    }
    assert.deepStrictEqual(files(), ['message'], 'empty again');
  });

  it('keeps the statements run in the History, to run again or save as a query', async () => {
    const api = await getApi();
    const tree = api.sqlQueries;
    const historyRoot = tree.getChildren().find((n) => n.kind === 'historyRoot')!;
    const items = tree.getChildren(historyRoot);
    assert.ok(items.length >= 3);
    const first = items[0];
    assert.ok(first.kind === 'history');
    assert.strictEqual(String(tree.getTreeItem(first).description).split(' · ')[0], db);
    const select = items.find((n) => n.kind === 'history' && n.entry.ok && /^select/i.test(n.entry.sql.replace(/^--[^\n]*\n/gm, '')))!;
    const again = (await vscode.commands.executeCommand('ablDbManager.sql.history.rerun', select, { parameters: { name: 'x' } })) as SqlStatementOutcome[];
    assert.ok(again?.length && !again[0].error, again?.[0]?.error?.message);
    const saved = (await vscode.commands.executeCommand('ablDbManager.sql.history.save', select, { name: 'from history', root: 'workspace' })) as string;
    assert.match(fs.readFileSync(saved, 'utf8'), /^-- @db sqldb\n/);
    fs.rmSync(saved);
    await vscode.commands.executeCommand('ablDbManager.sql.history.remove', tree.getChildren(historyRoot)[0]);
    assert.strictEqual(api.sql.history.entries().length, tree.getChildren(historyRoot).length);
    await vscode.commands.executeCommand('ablDbManager.sql.history.clear', undefined, { confirm: false });
    assert.deepStrictEqual(api.sql.history.entries(), []);
  });

  it('completes tables and columns from the schema, quoting names when needed', async () => {
    const doc = await newQuery('-- @db sqldb\nSELECT c. FROM PUB."Customer" c;\nSELECT * FROM ');
    const at = async (needle: string, delta = 0) => {
      const list = (await vscode.commands.executeCommand('vscode.executeCompletionItemProvider', doc.uri, doc.positionAt(doc.getText().indexOf(needle) + needle.length + delta))) as vscode.CompletionList;
      return list.items.map((i) => ({ label: typeof i.label === 'string' ? i.label : i.label.label, insert: typeof i.insertText === 'string' ? i.insertText : undefined, kind: i.kind }));
    };
    const columns = await at('SELECT c.');
    assert.ok(columns.some((i) => i.label === 'CustNum' && i.kind === vscode.CompletionItemKind.Field), `columns of the alias: ${JSON.stringify(columns.slice(0, 8))}`);
    assert.ok(!columns.some((i) => i.kind === vscode.CompletionItemKind.Struct), 'no tables after alias.');
    const tables = await at('SELECT * FROM ');
    assert.ok(tables.some((i) => i.label === 'Customer' && i.insert === 'Customer'));
    assert.ok(tables.some((i) => i.label === 'Order' && i.insert === '"Order"'), 'reserved word quoted');
    const hover = (await vscode.commands.executeCommand('vscode.executeHoverProvider', doc.uri, doc.positionAt(doc.getText().indexOf('Customer') + 2))) as vscode.Hover[];
    const text = hover.flatMap((h) => h.contents.map((c) => (typeof c === 'string' ? c : c.value))).join('\n');
    assert.match(text, /PUB\.Customer/);
    assert.match(text, /CustNum/);
  });

  it('explains a statement with its query plan and updates the SQL statistics of a table', async () => {
    const doc = await newQuery('-- @db sqldb\nSELECT "Name" FROM PUB."Customer" WHERE "CustNum" > 10;');
    const outcomes = (await vscode.commands.executeCommand('ablDbManager.sql.explain', { uri: doc.uri.toString(), offset: doc.getText().indexOf('SELECT') })) as SqlStatementOutcome[];
    assert.strictEqual(outcomes.length, 2);
    assert.match(outcomes[1].statement, /^-- plan of:/);
    const plan = outcomes[1].result as SqlRowsResult;
    assert.ok(plan.rows.length > 0, outcomes[1].error?.message);
    assert.strictEqual(await vscode.commands.executeCommand('ablDbManager.sql.updateStatistics', { ...ref(), table: 'Customer' }), true);
  });

  it('closes the engine on Disconnect SQL', async () => {
    const api = await getApi();
    const c = api.sql.connections.find(sessionId, db)!;
    await vscode.commands.executeCommand('ablDbManager.sql.disconnect', ref());
    await c.engine.exited;
    assert.strictEqual(api.sql.connections.find(sessionId, db), undefined);
  });
});
