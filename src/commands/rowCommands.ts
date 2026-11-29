import * as path from 'node:path';
import * as vscode from 'vscode';
import { writeBackup } from '../data/backup';
import type { EditorMode, EditorRecord } from '../data/messages';
import { RecordEditor } from '../data/recordEditor';
import type { TablePanel, TablePanelRegistry } from '../data/tablePanel';
import type { RecordValues } from '../query/types';
import type { Logger } from '../util/logger';
import { primaryKeyLabel } from '../data/recordDiff';

/** Records read per backend request */
const READ_BATCH = 200;
/** Most records the record editor opens at once */
export const MAX_EDITOR_RECORDS = 500;

export interface RowArg {
  panelKey: string;
  rowids: string[];
  column?: string;
  /** false skips the delete confirmation (tests / automation) */
  confirm?: boolean;
}

export class EditorRegistry implements vscode.Disposable {
  readonly open = new Set<RecordEditor>();
  last?: RecordEditor;
  private readonly emitter = new vscode.EventEmitter<RecordEditor>();
  readonly onDidOpen = this.emitter.event;

  add(e: RecordEditor): void {
    this.open.add(e);
    this.last = e;
    e.onDidDispose(() => this.open.delete(e));
    this.emitter.fire(e);
  }

  dispose(): void {
    for (const e of this.open) e.dispose();
    this.emitter.dispose();
  }
}

/** Backup folder: ablDbManager.backup.folder (relative to the project) or the extension storage */
export function backupFolderFor(panel: TablePanel | undefined, storage: string): string | undefined {
  const cfg = vscode.workspace.getConfiguration('ablDbManager.backup');
  if (!cfg.get<boolean>('enabled', true)) return undefined;
  const folder = cfg.get<string>('folder', '');
  if (!folder) return path.join(storage, 'backup');
  return path.isAbsolute(folder) ? folder : path.resolve(panel?.session.project?.rootDir ?? storage, folder);
}

export function registerRowCommands(
  panels: TablePanelRegistry,
  editors: EditorRegistry,
  extensionUri: vscode.Uri,
  storage: string,
  logger: Logger,
): vscode.Disposable[] {
  const panelOf = (arg?: RowArg): TablePanel => {
    const p = arg?.panelKey ? panels.find(arg.panelKey) : panels.active();
    if (!p) throw new Error('No ABL Database Manager table panel is active');
    return p;
  };

  /** Every record of the list (in batches); records deleted meanwhile are skipped */
  const readRecords = async (panel: TablePanel, rowids: string[]): Promise<EditorRecord[]> => {
    const { db, table } = panel.ref;
    const out: EditorRecord[] = [];
    for (let i = 0; i < rowids.length; i += READ_BATCH) {
      const r = await panel.session.request<{ records: RecordValues[]; missing: string[] }>('query.getRecords', { db, table, rowids: rowids.slice(i, i + READ_BATCH) });
      for (const rec of r.records) out.push({ rowid: rec.rowid, values: rec.values });
    }
    return out;
  };

  /** The record editor shows one form for all records: refuse more than it can handle instead of truncating */
  const readForEditor = (panel: TablePanel, rowids: string[]): Promise<EditorRecord[]> => {
    if (rowids.length > MAX_EDITOR_RECORDS) {
      throw new Error(`Select at most ${MAX_EDITOR_RECORDS} records to view or edit at once (${rowids.length} selected)`);
    }
    return readRecords(panel, rowids);
  };

  const openEditor = async (panel: TablePanel, mode: EditorMode, records: EditorRecord[]): Promise<RecordEditor> => {
    const fields = await panel.session.schema.fields(panel.ref.db, panel.ref.table);
    const indexes = await panel.session.schema.indexes(panel.ref.db, panel.ref.table);
    const key = records.length === 1 && mode !== 'create' ? primaryKeyLabel(indexes, records[0].values) : '';
    const editor = new RecordEditor(panel.session, panel.ref, mode, fields, records, {
      titleSuffix: key,
      extensionUri,
      backupFolder: () => backupFolderFor(panel, storage),
      logger,
    });
    editor.onDidSave((o) => void panel.applyChanges(o.updated, o.added).catch((e) => logger.error(e as Error)));
    editors.add(editor);
    return editor;
  };

  const requireRows = (arg?: RowArg): string[] => {
    if (!arg?.rowids?.length) throw new Error('Select one or more records first');
    return arg.rowids;
  };

  const wrap =
    (fn: (arg?: RowArg) => Promise<unknown>) =>
    async (arg?: RowArg): Promise<unknown> => {
      try {
        return await fn(arg);
      } catch (e) {
        void vscode.window.showErrorMessage(`ABL Database Manager: ${(e as Error).message}`);
        return undefined;
      }
    };

  return [
    vscode.commands.registerCommand(
      'ablDbManager.row.edit',
      wrap(async (arg) => {
        const panel = panelOf(arg);
        return openEditor(panel, panel.isReadOnly ? 'view' : 'edit', await readForEditor(panel, requireRows(arg)));
      }),
    ),
    vscode.commands.registerCommand(
      'ablDbManager.row.view',
      wrap(async (arg) => {
        const panel = panelOf(arg);
        return openEditor(panel, 'view', await readForEditor(panel, requireRows(arg)));
      }),
    ),
    vscode.commands.registerCommand(
      'ablDbManager.row.add',
      wrap(async (arg) => {
        const panel = panelOf(arg);
        if (panel.isReadOnly) throw new Error(`${panel.ref.table} is read-only`);
        const d = await panel.session.request<{ values: Record<string, unknown> }>('crud.defaults', { db: panel.ref.db, table: panel.ref.table });
        return openEditor(panel, 'create', [{ rowid: '', values: d.values }]);
      }),
    ),
    vscode.commands.registerCommand(
      'ablDbManager.row.clone',
      wrap(async (arg) => {
        const panel = panelOf(arg);
        if (panel.isReadOnly) throw new Error(`${panel.ref.table} is read-only`);
        const rows = requireRows(arg);
        if (rows.length !== 1) throw new Error('Select exactly one record to clone');
        return openEditor(panel, 'clone', await readForEditor(panel, rows));
      }),
    ),
    vscode.commands.registerCommand(
      'ablDbManager.row.delete',
      wrap(async (arg) => {
        const panel = panelOf(arg);
        if (panel.isReadOnly) throw new Error(`${panel.ref.table} is read-only`);
        const rowids = requireRows(arg);
        if (arg?.confirm !== false) {
          const ok = await vscode.window.showWarningMessage(
            `Delete ${rowids.length} record${rowids.length > 1 ? 's' : ''} from ${panel.ref.db}.${panel.ref.table}?`,
            { modal: true, detail: 'The records are deleted in one transaction. A backup is written first when backups are enabled.' },
            'Delete',
          );
          if (ok !== 'Delete') return undefined;
        }
        const folder = backupFolderFor(panel, storage);
        let backup: string | undefined;
        if (folder) backup = writeBackup(folder, panel.ref.db, panel.ref.table, 'delete', await readRecords(panel, rowids));
        const r = await panel.session.request<{ deleted: number }>('crud.delete', {
          db: panel.ref.db,
          table: panel.ref.table,
          rowids,
          disableTriggers: vscode.workspace.getConfiguration('ablDbManager.edit').get<boolean>('disableTriggers', false),
        });
        await panel.applyChanges([], [], rowids);
        logger.info(`deleted ${r.deleted} record(s) from ${panel.ref.db}.${panel.ref.table}${backup ? `, backup ${backup}` : ''}`);
        return { ...r, backup };
      }),
    ),
  ];
}
