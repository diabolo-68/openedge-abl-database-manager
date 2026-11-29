import * as path from 'node:path';
import * as vscode from 'vscode';
import type { ProjectSession, SessionManager } from '../backend/sessionManager';
import type { TablePanel, TablePanelRegistry } from '../data/tablePanel';
import { ExportResult, ImportReport, QuerySpec, exportData, importData, importReportMarkdown, prepareImport } from '../export/exportService';
import { ExportFormat, FORMAT_INFO } from '../export/formats';
import { expandTemplate, sanitizePath } from '../export/template';
import type { SchemaNode } from '../schema/schemaTree';
import type { Logger } from '../util/logger';
import { asTableRef } from './schemaCommands';

export interface ExportArg {
  panelKey?: string;
  rowids?: string[];
  sessionId?: string;
  db?: string;
  table?: string;
  /** skip prompts (automation / tests) */
  format?: ExportFormat;
  file?: string;
  scope?: 'selection' | 'all';
}

export interface ImportArg {
  panelKey?: string;
  sessionId?: string;
  db?: string;
  table?: string;
  file?: string;
  /** check = dry run only, load = check then load without asking */
  mode?: 'check' | 'load';
  disableTriggers?: boolean;
}

interface Target {
  session: ProjectSession;
  db: string;
  table: string;
  panel?: TablePanel;
}

function dumpConfig() {
  const cfg = vscode.workspace.getConfiguration('ablDbManager.dump');
  return {
    folder: cfg.get<string>('folder', ''),
    template: cfg.get<string>('fileTemplate', '<DUMPNAME>.<EXT>'),
    delimiter: cfg.get<string>('csvDelimiter', ','),
    maxRows: cfg.get<number>('maxRows', 0),
  };
}

export function defaultDumpFile(session: ProjectSession, db: string, table: string, dumpName: string | undefined, ext: string, action = 'dump'): string {
  const c = dumpConfig();
  const root = session.project?.rootDir ?? process.cwd();
  const folder = c.folder ? (path.isAbsolute(c.folder) ? c.folder : path.resolve(root, c.folder)) : root;
  return path.resolve(folder, sanitizePath(expandTemplate(c.template, { db, table, dumpName, ext, action, userId: process.env.USER ?? process.env.USERNAME })));
}

export function registerExportCommands(sessions: SessionManager, panels: TablePanelRegistry, logger: Logger): vscode.Disposable[] {
  const target = (arg?: ExportArg | ImportArg | SchemaNode): Target => {
    const a = arg as ExportArg | undefined;
    if (a?.panelKey) {
      const p = panels.find(a.panelKey);
      if (p) return { session: p.session, db: p.ref.db, table: p.ref.table, panel: p };
    }
    const ref = asTableRef(arg);
    if (ref) {
      const s = sessions.get(ref.sessionId);
      if (s) return { session: s, db: ref.db, table: ref.table, panel: panels.find(`${ref.sessionId}|${ref.db}|${ref.table}`) };
    }
    const p = panels.active();
    if (p) return { session: p.session, db: p.ref.db, table: p.ref.table, panel: p };
    throw new Error('Open a table first (or run the command from a table in the ABL Database Manager tree)');
  };

  const reportDone = async (r: ExportResult, what: string) => {
    const extra = r.truncated ? ' (limited by ablDbManager.dump.maxRows)' : r.cancelled ? ' (cancelled)' : '';
    const choice = await vscode.window.showInformationMessage(`ABL Database Manager: ${r.records} record(s) ${what} to ${path.basename(r.file)}${extra}`, 'Open', 'Reveal');
    if (choice === 'Open') await vscode.commands.executeCommand('vscode.open', vscode.Uri.file(r.file));
    if (choice === 'Reveal') await vscode.commands.executeCommand('revealFileInOS', vscode.Uri.file(r.file));
  };

  const doExport = async (arg?: ExportArg): Promise<ExportResult | undefined> => {
    const t = target(arg);
    let format = arg?.format;
    if (!format) {
      const pick = await vscode.window.showQuickPick(
        (Object.keys(FORMAT_INFO) as ExportFormat[]).map((f) => ({ label: FORMAT_INFO[f].label, description: `.${FORMAT_INFO[f].ext}`, detail: FORMAT_INFO[f].description, f })),
        { placeHolder: `Export ${t.db}.${t.table} as…` },
      );
      if (!pick) return undefined;
      format = pick.f;
    }
    let rowids = arg?.rowids?.length ? arg.rowids : undefined;
    if (rowids && !arg?.scope && !arg?.file) {
      const scope = await vscode.window.showQuickPick(
        [
          { label: `Selected records (${rowids.length})`, s: 'selection' as const },
          { label: 'All records of the current query', s: 'all' as const },
        ],
        { placeHolder: 'Which records?' },
      );
      if (!scope) return undefined;
      if (scope.s === 'all') rowids = undefined;
    } else if (arg?.scope === 'all') rowids = undefined;

    const info = await t.session.schema.table(t.db, t.table);
    let file = arg?.file;
    if (!file) {
      const uri = await vscode.window.showSaveDialog({
        defaultUri: vscode.Uri.file(defaultDumpFile(t.session, t.db, t.table, info?.dumpName, FORMAT_INFO[format].ext)),
        filters: { [FORMAT_INFO[format].label]: [FORMAT_INFO[format].ext] },
        title: `Export ${t.db}.${t.table}`,
      });
      if (!uri) return undefined;
      file = uri.fsPath;
    }
    const last = t.panel?.lastQuery;
    const q: QuerySpec = { db: t.db, table: t.table, where: last?.where, useIndex: last?.useIndex, by: last?.by, sort: last?.sort };
    const c = dumpConfig();
    const fmt = format;
    const out = file;
    const result = await vscode.window.withProgress(
      { location: vscode.ProgressLocation.Notification, title: `Exporting ${t.table}`, cancellable: true },
      (progress, token) =>
        exportData(t.session, q, fmt, out, {
          rowids,
          maxRows: c.maxRows || undefined,
          delimiter: c.delimiter,
          isCancelled: () => token.isCancellationRequested,
          onProgress: (n) => progress.report({ message: `${n} records` }),
          timeoutSeconds: Math.max(600, vscode.workspace.getConfiguration('ablDbManager.backend').get<number>('requestTimeout', 60)),
        }),
    );
    logger.info(`exported ${result.records} record(s) of ${t.db}.${t.table} to ${result.file}`);
    if (!arg?.file) void reportDone(result, 'exported');
    return result;
  };

  const doImport = async (arg?: ImportArg): Promise<ImportReport | undefined> => {
    const t = target(arg);
    if (t.session.isReadOnly(t.db) || t.table.startsWith('_')) throw new Error(`${t.db}.${t.table} is read-only`);
    let file = arg?.file;
    if (!file) {
      const uris = await vscode.window.showOpenDialog({
        canSelectMany: false,
        filters: { 'Data files': ['csv', 'json', 'd', 'txt'] },
        defaultUri: t.session.project ? vscode.Uri.file(t.session.project.rootDir) : undefined,
        title: `Load data into ${t.db}.${t.table}`,
      });
      if (!uris?.length) return undefined;
      file = uris[0].fsPath;
    }
    const fields = await t.session.schema.fields(t.db, t.table);
    const prepared = prepareImport(file, fields, undefined);
    const disableTriggers = arg?.disableTriggers ?? vscode.workspace.getConfiguration('ablDbManager.edit').get<boolean>('disableTriggers', false);
    const timeoutSeconds = Math.max(600, vscode.workspace.getConfiguration('ablDbManager.backend').get<number>('requestTimeout', 60));
    const run = (dryRun: boolean) =>
      vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: `${dryRun ? 'Checking' : 'Loading'} ${path.basename(file!)}` }, (progress) =>
        importData(t.session, t.db, t.table, file!, prepared, { dryRun, disableTriggers, timeoutSeconds, onProgress: (n) => progress.report({ message: `${n} records` }) }),
      );
    // 1. check (dry run inside a transaction that is undone)
    const check = await run(true);
    if (arg?.mode === 'check') return check;
    if (!arg?.mode) {
      if (check.problems.length) {
        const doc = await vscode.workspace.openTextDocument({ language: 'markdown', content: importReportMarkdown(t.db, t.table, check) });
        await vscode.window.showTextDocument(doc, { preview: true, viewColumn: vscode.ViewColumn.Beside });
      }
      const summary = `${check.loaded} of ${check.records} record(s) can be loaded into ${t.db}.${t.table}` + (check.problems.length ? `, ${check.problems.length} problem(s)` : '') + (check.unmatched.length ? `; ignored columns: ${check.unmatched.join(', ')}` : '');
      const go = await vscode.window.showWarningMessage(summary, { modal: true, detail: 'Records with problems are skipped.' }, 'Load');
      if (go !== 'Load') return check;
    }
    // 2. load
    const report = await run(false);
    logger.info(`loaded ${report.loaded} record(s) into ${t.db}.${t.table} from ${file} (${report.problems.length} problem(s))`);
    if (t.panel && report.rowids.length) await t.panel.applyChanges([], report.rowids.slice(0, 1000));
    else if (t.panel && report.loaded) await t.panel.handle({ type: 'run', where: t.panel.lastQuery?.userWhere ?? '', filters: {}, sort: t.panel.lastQuery?.sort ?? [] });
    if (!arg?.mode) void vscode.window.showInformationMessage(`ABL Database Manager: ${report.loaded} record(s) loaded into ${t.table}${report.problems.length ? `, ${report.problems.length} problem(s)` : ''}`);
    return report;
  };

  const doDumpDf = async (arg?: SchemaNode | { sessionId: string; db: string; tables?: string; file?: string }): Promise<string | undefined> => {
    let session: ProjectSession | undefined;
    let db: string;
    let tables = 'ALL';
    let file: string | undefined;
    const node = arg as SchemaNode | undefined;
    if (node && 'kind' in node && node.kind === 'db') {
      session = node.session;
      db = node.db.name;
    } else if (node && 'kind' in node && node.kind === 'table') {
      session = node.session;
      db = node.db;
      tables = node.table.name;
    } else if (arg && 'sessionId' in arg) {
      session = sessions.get(arg.sessionId);
      db = arg.db;
      tables = arg.tables ?? 'ALL';
      file = arg.file;
    } else {
      const t = target(undefined);
      session = t.session;
      db = t.db;
      tables = t.table;
    }
    if (!session) throw new Error('unknown project');
    if (!file) {
      const uri = await vscode.window.showSaveDialog({
        defaultUri: vscode.Uri.file(defaultDumpFile(session, db, tables === 'ALL' ? db : tables, tables === 'ALL' ? db : tables.toLowerCase(), 'df', 'df')),
        filters: { 'Data definitions': ['df'] },
        title: `Dump definitions of ${tables === 'ALL' ? db : tables}`,
      });
      if (!uri) return undefined;
      file = uri.fsPath;
    }
    await session.request('dump.dumpDf', { db, tables, file }, { timeoutSeconds: 600 });
    if (!(arg && 'file' in arg && arg.file)) {
      const choice = await vscode.window.showInformationMessage(`ABL Database Manager: definitions written to ${path.basename(file)}`, 'Open');
      if (choice === 'Open') await vscode.commands.executeCommand('vscode.open', vscode.Uri.file(file));
    }
    return file;
  };

  const wrap =
    <A, R>(fn: (arg?: A) => Promise<R>) =>
    async (arg?: A): Promise<R | undefined> => {
      try {
        return await fn(arg);
      } catch (e) {
        void vscode.window.showErrorMessage(`ABL Database Manager: ${(e as Error).message}`);
        logger.error(e as Error);
        return undefined;
      }
    };

  return [
    vscode.commands.registerCommand('ablDbManager.exportData', wrap(doExport)),
    vscode.commands.registerCommand('ablDbManager.importData', wrap(doImport)),
    vscode.commands.registerCommand('ablDbManager.dumpDf', wrap(doDumpDf)),
    vscode.commands.registerCommand('ablDbManager.row.export', wrap(doExport)),
    vscode.commands.registerCommand('ablDbManager.row.import', wrap((a?: ImportArg) => doImport(a))),
  ];
}
