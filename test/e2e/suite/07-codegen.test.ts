import * as assert from 'node:assert';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import type { GeneratedCode } from '../../../src/commands/codegenCommands';
import { getApi, waitFor } from './helpers';

const ws = process.env.DD_E2E_WORKSPACE!;

describe('Phase 7 — code generation', () => {
  let ref: { sessionId: string; db: string; table: string };

  before(async () => {
    const s = (await getApi()).sessions.list()[0];
    ref = { sessionId: s.id, db: 's2k', table: 'Customer' };
  });

  for (const id of ['temp-table', 'assign', 'for-each', 'buffer-copy', 'bulk-delete', 'dump-load', 'active-record']) {
    it(`generates ${id}`, async () => {
      const r = (await vscode.commands.executeCommand('ablDbManager.generateCode', { ...ref, generator: id, options: { style: 'full' }, show: false })) as GeneratedCode;
      assert.ok(r && r.code.length > 20, 'code generated');
      assert.ok(r.code.includes('Customer'));
    });
  }

  it('opens the generated code in an editor', async () => {
    const r = (await vscode.commands.executeCommand('ablDbManager.generateCode', { ...ref, generator: 'active-record' })) as GeneratedCode;
    assert.ok(r.document);
    assert.strictEqual(vscode.window.activeTextEditor?.document, r.document);
    assert.match(r.document!.getText(), /class CustomerRecord:/);
    await vscode.commands.executeCommand('workbench.action.revertAndCloseActiveEditor');
  });

  it('compile-checks an ABL file against the connected databases and reports diagnostics', async () => {
    const good = path.join(ws, 'src', 'good.p');
    fs.writeFileSync(good, 'for each Customer no-lock where Customer.CustNum > 0:\n  display Customer.Name.\nend.\n');
    const ok = (await vscode.commands.executeCommand('ablDbManager.compileCheck', { uri: vscode.Uri.file(good), sessionId: ref.sessionId })) as { ok: boolean };
    assert.strictEqual(ok.ok, true);
    const bad = path.join(ws, 'src', 'bad.p');
    fs.writeFileSync(bad, 'for each Customer no-lock:\n  display Customer.NoSuchField.\nend.\n');
    const ko = (await vscode.commands.executeCommand('ablDbManager.compileCheck', { uri: vscode.Uri.file(bad), sessionId: ref.sessionId })) as { ok: boolean };
    assert.strictEqual(ko.ok, false);
    const diags = await waitFor(() => vscode.languages.getDiagnostics(vscode.Uri.file(bad)).filter((d) => d.source === 'ABL Database Manager compile'), 'diagnostics');
    assert.ok(diags.some((d) => /NoSuchField/.test(d.message)));
    assert.strictEqual(diags[0].range.start.line, 1);
  });

  it('renders a user template from the template folder', async () => {
    const folder = (await vscode.commands.executeCommand('ablDbManager.openTemplateFolder', { sessionId: ref.sessionId, open: false })) as string;
    assert.ok(fs.existsSync(path.join(folder, 'temp-table.i.tpl')));
    const r = (await vscode.commands.executeCommand('ablDbManager.generateCode', { ...ref, table: 'SalesRep', generator: 'template:temp-table.i.tpl', show: false })) as GeneratedCode;
    assert.strictEqual(r.ext, 'i');
    assert.match(r.code, /define temp-table ttSalesRep no-undo/);
    assert.match(r.code, /field MonthQuota as integer extent 12/);
    assert.match(r.code, /index SalesRep is unique SalesRep/);
  });

  it('opens the template in a VS Code editor, not in the OS file explorer', async () => {
    await vscode.commands.executeCommand('ablDbManager.openTemplateFolder', { sessionId: ref.sessionId });
    await waitFor(() => vscode.window.activeTextEditor?.document.fileName.endsWith('temp-table.i.tpl'), 'template editor');
    await vscode.commands.executeCommand('workbench.action.closeActiveEditor');
  });
});
