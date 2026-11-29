import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import type { ProjectSession, SessionManager } from '../backend/sessionManager';
import { CodegenContext, CodegenOptions, GENERATORS, className, generatorById } from '../codegen/generators';
import { renderTemplate, templateExtension, templateModel } from '../codegen/templateEngine';
import { listTemplates } from '../codegen/templateFiles';

export { listTemplates };
import type { TablePanelRegistry } from '../data/tablePanel';
import type { Logger } from '../util/logger';
import { pickSession } from '../util/pick';
import { asTableRef } from './schemaCommands';

export interface GenerateArg {
  panelKey?: string;
  sessionId?: string;
  db?: string;
  table?: string;
  /** built-in generator id or "template:<file>" */
  generator?: string;
  options?: CodegenOptions;
  /** false: return the code without opening an editor */
  show?: boolean;
}

export interface GeneratedCode {
  code: string;
  ext: string;
  generator: string;
  document?: vscode.TextDocument;
}

export function templateFolder(session: ProjectSession): string {
  const f = vscode.workspace.getConfiguration('ablDbManager.codegen').get<string>('templateFolder', '.ablDbManager/templates');
  return path.isAbsolute(f) ? f : path.resolve(session.project?.rootDir ?? '.', f);
}

/** "abl" when a language extension (OpenEdge ABL) provides it, otherwise plain text */
async function language(ext: string): Promise<string> {
  if (!['p', 'i', 'w', 'cls', 't'].includes(ext)) return 'plaintext';
  return (await vscode.languages.getLanguages()).includes('abl') ? 'abl' : 'plaintext';
}

export function registerCodegenCommands(sessions: SessionManager, panels: TablePanelRegistry, logger: Logger): vscode.Disposable[] {
  const diagnostics = vscode.languages.createDiagnosticCollection('ablDbManager');

  const contextFor = async (arg?: GenerateArg | unknown): Promise<{ session: ProjectSession; ctx: CodegenContext }> => {
    const a = arg as GenerateArg | undefined;
    const panel = a?.panelKey ? panels.find(a.panelKey) : undefined;
    const ref = panel ? panel.ref : (asTableRef(arg) ?? panels.active()?.ref);
    if (!ref) throw new Error('Select a table in the ABL Database Manager tree or open a table first');
    const session = sessions.get(ref.sessionId);
    if (!session) throw new Error('unknown project');
    const table = await session.schema.table(ref.db, ref.table);
    if (!table) throw new Error(`table ${ref.table} not found`);
    const last = (panel ?? panels.find(`${ref.sessionId}|${ref.db}|${ref.table}`))?.lastQuery;
    return {
      session,
      ctx: {
        db: ref.db,
        table,
        fields: await session.schema.fields(ref.db, ref.table),
        indexes: await session.schema.indexes(ref.db, ref.table),
        where: last?.where,
        useIndex: last?.useIndex,
        by: last?.by,
        sort: last?.sort,
      },
    };
  };

  const generate = async (arg?: GenerateArg | unknown): Promise<GeneratedCode | undefined> => {
    const a = (arg ?? {}) as GenerateArg;
    const { session, ctx } = await contextFor(arg);
    const folder = templateFolder(session);
    let id = a.generator;
    if (!id) {
      const items: (vscode.QuickPickItem & { id: string })[] = [
        ...GENERATORS.map((g) => ({ label: g.label, detail: g.description, id: g.id })),
        ...listTemplates(folder).map((f) => ({ label: `$(file-code) ${f}`, detail: `User template (${folder})`, id: `template:${f}` })),
      ];
      const pick = await vscode.window.showQuickPick(items, { placeHolder: `Generate code for ${ctx.db}.${ctx.table.name}`, matchOnDetail: true });
      if (!pick) return undefined;
      id = pick.id;
    }
    const cfg = vscode.workspace.getConfiguration('ablDbManager.codegen');
    const opts: CodegenOptions = { abbreviate: cfg.get<boolean>('abbreviateTypes', false), qualify: cfg.get<boolean>('qualifyDatabase', true), ...(a.options ?? {}) };
    let code: string;
    let ext: string;
    if (id.startsWith('template:')) {
      const file = path.join(folder, id.slice('template:'.length));
      code = renderTemplate(fs.readFileSync(file, 'utf8'), templateModel(ctx));
      ext = templateExtension(path.basename(file));
    } else {
      const g = generatorById(id);
      if (!g) throw new Error(`unknown generator ${id}`);
      if (g.id === 'temp-table' && !a.options?.style && a.show !== false) {
        const style = await vscode.window.showQuickPick(
          [
            { label: 'All field definitions', s: 'full' as const },
            { label: 'LIKE the database table', s: 'like' as const },
          ],
          { placeHolder: 'Temp-table style' },
        );
        if (!style) return undefined;
        opts.style = style.s;
      }
      code = g.generate(ctx, opts);
      ext = g.ext;
    }
    logger.info(`generated ${id} for ${ctx.db}.${ctx.table.name}`);
    if (a.show === false) return { code, ext, generator: id };
    const document = await vscode.workspace.openTextDocument({ content: code, language: await language(ext) });
    await vscode.window.showTextDocument(document, { preview: false });
    return { code, ext, generator: id, document };
  };

  const compileCheck = async (arg?: { uri?: vscode.Uri; sessionId?: string }): Promise<{ ok: boolean; messages: { row: number; message: string }[] } | undefined> => {
    const doc = arg?.uri ? await vscode.workspace.openTextDocument(arg.uri) : vscode.window.activeTextEditor?.document;
    if (!doc) throw new Error('No active editor');
    const session = await pickSession(sessions, arg?.sessionId);
    if (!session) return undefined;
    const ext = path.extname(doc.fileName).slice(1).toLowerCase() || 'p';
    const clsName = ext === 'cls' ? path.basename(doc.fileName, '.cls') || className('Generated') : undefined;
    const r = await session.request<{ ok: boolean; messages: { row: number; message: string; error: boolean }[] }>('session.compileCheck', {
      code: doc.getText(),
      ext: ['p', 'i', 'cls', 'w', 't'].includes(ext) ? (ext === 'w' || ext === 't' ? 'p' : ext) : 'p',
      className: clsName,
    });
    const seen = new Set<string>();
    diagnostics.set(
      doc.uri,
      r.messages
        .filter((m) => !/Could not understand line/.test(m.message) || r.messages.length === 1)
        .filter((m) => !seen.has(m.message) && seen.add(m.message))
        .map((m) => {
          const line = Math.max(0, Math.min(doc.lineCount - 1, (m.row || 1) - 1));
          const d = new vscode.Diagnostic(doc.lineAt(line).range, m.message, r.ok ? vscode.DiagnosticSeverity.Warning : vscode.DiagnosticSeverity.Error);
          d.source = 'ABL Database Manager compile';
          return d;
        }),
    );
    if (r.ok) void vscode.window.setStatusBarMessage('$(check) ABL Database Manager: compiles with the connected databases', 4000);
    return r;
  };

  const wrap =
    <A, R>(fn: (arg?: A) => Promise<R>) =>
    async (arg?: A): Promise<R | undefined> => {
      try {
        return await fn(arg);
      } catch (e) {
        void vscode.window.showErrorMessage(`ABL Database Manager: ${(e as Error).message}`);
        return undefined;
      }
    };

  return [
    diagnostics,
    vscode.commands.registerCommand('ablDbManager.generateCode', wrap(generate)),
    vscode.commands.registerCommand('ablDbManager.compileCheck', wrap(compileCheck)),
    vscode.commands.registerCommand('ablDbManager.row.generate', wrap(generate)),
    vscode.commands.registerCommand(
      'ablDbManager.openTemplateFolder',
      wrap(async (arg?: unknown) => {
        const s = await pickSession(sessions, arg);
        if (!s) return;
        const folder = templateFolder(s);
        fs.mkdirSync(folder, { recursive: true });
        const sample = path.join(folder, 'temp-table.i.tpl');
        if (!listTemplates(folder).length) {
          fs.writeFileSync(
            sample,
            [
              '{{! OpenEdge ABL - Database Manager user template — see README "Generate your own code" }}',
              '/* {{db}}.{{tableName}} generated {{date}} */',
              'define temp-table tt{{tableName}} no-undo',
              '{{#fields}}{{^isLob}}  field {{name}} as {{ablType}}{{#isExtent}} extent {{extent}}{{/isExtent}} label "{{label}}"',
              '{{/isLob}}{{/fields}}{{#indexes}}  index {{name}}{{#unique}} is unique{{/unique}}{{#fields}} {{name}}{{/fields}}',
              '{{/indexes}}  .',
              '',
            ].join('\n'),
          );
        }
        // open the template in VS Code (an OS file explorer would point at the remote side in a dev container)
        if (!(arg && typeof arg === 'object' && (arg as { open?: boolean }).open === false)) {
          await vscode.commands.executeCommand('vscode.open', vscode.Uri.file(path.join(folder, listTemplates(folder)[0])));
        }
        return folder;
      }),
    ),
  ];
}
