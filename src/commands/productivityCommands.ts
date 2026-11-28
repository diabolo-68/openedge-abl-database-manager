import * as vscode from 'vscode';
import type { SessionManager } from '../backend/sessionManager';
import { differences, recordText, tableFromWord } from '../data/recordDiff';
import type { TablePanel, TablePanelRegistry } from '../data/tablePanel';
import type { RecordValues } from '../query/types';
import type { SchemaNode, SchemaTreeProvider } from '../schema/schemaTree';
import { DEFAULT_GROUP, FavouritesStore, SavedQuery, SavedQueryStore } from '../state/favourites';
import { EMPTY_LAYOUT } from '../data/messages';
import type { ViewStore } from '../state/stores';
import type { Logger } from '../util/logger';
import { asTableRef } from './schemaCommands';

export const RECORD_SCHEME = 'datadigger-record';

/** Read-only documents holding record JSON for the diff editor */
export class RecordDocuments implements vscode.TextDocumentContentProvider {
  private readonly docs = new Map<string, string>();
  private n = 0;
  add(name: string, content: string): vscode.Uri {
    const uri = vscode.Uri.from({ scheme: RECORD_SCHEME, path: `/${++this.n}/${name}.json` });
    this.docs.set(uri.toString(), content);
    return uri;
  }
  provideTextDocumentContent(uri: vscode.Uri): string {
    return this.docs.get(uri.toString()) ?? '';
  }
}

interface PanelArg {
  panelKey?: string;
  rowids?: string[];
  name?: string;
  group?: string;
  /** saveQuery: view remembered with the query (null = none) */
  view?: string | null;
}

export function registerProductivityCommands(
  sessions: SessionManager,
  panels: TablePanelRegistry,
  tree: SchemaTreeProvider,
  favourites: FavouritesStore,
  queries: SavedQueryStore,
  views: ViewStore,
  logger: Logger,
): vscode.Disposable[] {
  const docs = new RecordDocuments();

  const panelOf = (arg?: PanelArg): TablePanel => {
    const p = arg?.panelKey ? panels.find(arg.panelKey) : panels.active();
    if (!p) throw new Error('No DataDigger table panel is active');
    return p;
  };

  const tableName = (arg?: unknown): string | undefined => {
    const a = arg as PanelArg | undefined;
    if (a?.panelKey) return panels.find(a.panelKey)?.ref.table;
    return asTableRef(arg)?.table ?? panels.active()?.ref.table;
  };

  const pickGroup = async (allowNew = true): Promise<string | undefined> => {
    const groups = favourites.groups();
    if (!groups.length && !allowNew) return undefined;
    const items: (vscode.QuickPickItem & { g?: string })[] = [
      ...(groups.length ? groups : [DEFAULT_GROUP]).map((g) => ({ label: g, g })),
      ...(allowNew ? [{ label: '$(add) New group…' }] : []),
    ];
    const pick = await vscode.window.showQuickPick(items, { placeHolder: 'Favourites group' });
    if (!pick) return undefined;
    if (pick.g) return pick.g;
    const name = await vscode.window.showInputBox({ prompt: 'Name of the new favourites group' });
    if (!name?.trim()) return undefined;
    await favourites.createGroup(name);
    return name.trim();
  };

  const wrap =
    <A, R>(fn: (arg?: A) => Promise<R>) =>
    async (arg?: A): Promise<R | undefined> => {
      try {
        return await fn(arg);
      } catch (e) {
        void vscode.window.showErrorMessage(`DataDigger: ${(e as Error).message}`);
        return undefined;
      }
    };

  const applySaved = async (panel: TablePanel, q: SavedQuery) => {
    const layout = q.view ? views.get(panel.ref.db, panel.ref.table, q.view) : undefined;
    if (q.view && layout) await panel.applyView(q.view, layout);
    panel.post({ type: 'setQuery', where: q.where, run: true, filters: q.filters, sort: q.sort });
  };

  return [
    vscode.workspace.registerTextDocumentContentProvider(RECORD_SCHEME, docs),

    // ---------------------------------------------------------------- favourites
    vscode.commands.registerCommand(
      'datadigger.addFavourite',
      wrap(async (arg?: unknown) => {
        const t = tableName(arg);
        if (!t) throw new Error('No table selected');
        const group = (arg as PanelArg)?.group ?? (favourites.groups().length <= 1 && !(arg as PanelArg)?.panelKey ? (favourites.groups()[0] ?? DEFAULT_GROUP) : await pickGroup());
        if (!group) return undefined;
        await favourites.add(t, group);
        tree.refresh();
        return group;
      }),
    ),
    vscode.commands.registerCommand(
      'datadigger.removeFavourite',
      wrap(async (arg?: unknown) => {
        const node = arg as SchemaNode | undefined;
        const t = tableName(arg);
        if (!t) throw new Error('No table selected');
        await favourites.remove(t, node && 'kind' in node && node.kind === 'table' ? node.favGroup : (arg as PanelArg)?.group);
        tree.refresh();
      }),
    ),
    vscode.commands.registerCommand(
      'datadigger.toggleFavourite',
      wrap(async (arg?: PanelArg) => {
        const t = tableName(arg);
        if (!t) throw new Error('No table selected');
        if (favourites.isFavourite(t)) await favourites.remove(t);
        else await favourites.add(t, favourites.groups()[0] ?? DEFAULT_GROUP);
        tree.refresh();
        const on = favourites.isFavourite(t);
        if (arg?.panelKey) panels.find(arg.panelKey)?.post({ type: 'info', message: on ? `${t} added to the favourites` : `${t} removed from the favourites` });
        return on;
      }),
    ),
    vscode.commands.registerCommand(
      'datadigger.renameFavouriteGroup',
      wrap(async (arg?: SchemaNode | { group: string; name: string }) => {
        const from = arg && 'group' in arg ? arg.group : await pickGroup(false);
        if (!from) return;
        const to = arg && 'name' in arg ? arg.name : await vscode.window.showInputBox({ prompt: `Rename group ${from}`, value: from });
        if (!to) return;
        await favourites.renameGroup(from, to);
        tree.refresh();
      }),
    ),
    vscode.commands.registerCommand(
      'datadigger.deleteFavouriteGroup',
      wrap(async (arg?: SchemaNode | { group: string; confirm?: boolean }) => {
        const group = arg && 'group' in arg ? arg.group : await pickGroup(false);
        if (!group) return;
        if (!(arg && 'confirm' in arg && arg.confirm === false)) {
          const ok = await vscode.window.showWarningMessage(`Delete the favourites group "${group}"?`, { modal: true }, 'Delete');
          if (ok !== 'Delete') return;
        }
        await favourites.deleteGroup(group);
        tree.refresh();
      }),
    ),

    // ---------------------------------------------------------------- saved queries
    vscode.commands.registerCommand(
      'datadigger.saveQuery',
      wrap(async (arg?: PanelArg) => {
        const panel = panelOf(arg);
        const last = panel.lastQuery;
        if (!last) throw new Error('Run a query first');
        const name = arg?.name ?? (await vscode.window.showInputBox({ prompt: `Name of the query on ${panel.ref.table}`, value: last.userWhere?.slice(0, 40) }));
        if (!name) return undefined;
        let view = arg?.view === undefined ? undefined : (arg.view ?? undefined);
        if (arg?.view === undefined && !arg?.name && panel.currentView) {
          const keep = await vscode.window.showQuickPick([`Remember the view "${panel.currentView}" with the query`, 'Do not remember a view'], {
            placeHolder: `Query "${name}"`,
          });
          if (!keep) return undefined;
          if (keep.startsWith('Remember')) view = panel.currentView;
        }
        const q: SavedQuery = { name, where: last.userWhere ?? '', filters: last.filters ?? {}, sort: last.sort, ...(view ? { view } : {}) };
        await queries.save(panel.ref.db, panel.ref.table, q);
        panel.post({ type: 'info', message: `Query "${name}" saved` });
        return q;
      }),
    ),
    vscode.commands.registerCommand(
      'datadigger.openSavedQuery',
      wrap(async (arg?: PanelArg | SchemaNode) => {
        let panel = (arg as PanelArg)?.panelKey ? panels.find((arg as PanelArg).panelKey!) : undefined;
        if (!panel) {
          const ref = asTableRef(arg);
          if (ref) {
            const s = sessions.get(ref.sessionId)!;
            panel = panels.open(s, ref);
          } else panel = panelOf();
        }
        const list = queries.list(panel.ref.db, panel.ref.table);
        let q = (arg as PanelArg)?.name ? list.find((x) => x.name === (arg as PanelArg).name) : undefined;
        if (!q && !(arg as PanelArg)?.name) {
          const items: (vscode.QuickPickItem & { q?: SavedQuery; save?: boolean })[] = [
            { label: '$(save) Save the current query…', save: true },
            ...list.map((x) => ({
              label: x.name,
              description: [x.where, ...Object.entries(x.filters).map(([k, v]) => `${k}: ${v}`), x.view ? `view ${x.view}` : ''].filter(Boolean).join(' · '),
              q: x,
              buttons: [{ iconPath: new vscode.ThemeIcon('trash'), tooltip: 'Delete' }],
            })),
          ];
          const qp = vscode.window.createQuickPick<(typeof items)[number]>();
          qp.items = items;
          qp.placeholder = `Saved queries of ${panel.ref.table}`;
          const picked = await new Promise<(typeof items)[number] | undefined>((resolve) => {
            qp.onDidAccept(() => resolve(qp.selectedItems[0]));
            qp.onDidHide(() => resolve(undefined));
            qp.onDidTriggerItemButton(async (e) => {
              if (e.item.q) {
                await queries.remove(panel!.ref.db, panel!.ref.table, e.item.q.name);
                qp.items = qp.items.filter((i) => i !== e.item);
              }
            });
            qp.show();
          });
          qp.dispose();
          if (!picked) return undefined;
          if (picked.save) return vscode.commands.executeCommand('datadigger.saveQuery', { panelKey: panel.key });
          q = picked.q;
        }
        if (!q) throw new Error('Saved query not found');
        panel.reveal();
        await applySaved(panel, q);
        return q;
      }),
    ),
    vscode.commands.registerCommand(
      'datadigger.deleteSavedQuery',
      wrap(async (arg?: PanelArg) => {
        const panel = panelOf(arg);
        const name = arg?.name ?? (await vscode.window.showQuickPick(queries.list(panel.ref.db, panel.ref.table).map((q) => q.name), { placeHolder: 'Delete saved query' }));
        if (!name) return;
        await queries.remove(panel.ref.db, panel.ref.table, name);
      }),
    ),

    // ---------------------------------------------------------------- named views
    vscode.commands.registerCommand(
      'datadigger.saveView',
      wrap(async (arg?: PanelArg) => {
        const panel = panelOf(arg);
        const { db, table } = panel.ref;
        const name =
          arg?.name ??
          (await vscode.window.showInputBox({
            prompt: `Save the current columns of ${table} (visible fields, order, formats, widths) as`,
            value: panel.currentView ?? '',
            validateInput: (v) => (v.trim() ? undefined : 'Enter a name'),
          }));
        if (!name?.trim()) return undefined;
        const layout = panel.currentLayout;
        await views.save(db, table, name, layout);
        await panel.applyView(name.trim(), layout);
        panel.post({ type: 'info', message: `View "${name.trim()}" saved` });
        return name.trim();
      }),
    ),
    vscode.commands.registerCommand(
      'datadigger.openView',
      wrap(async (arg?: PanelArg) => {
        const panel = panelOf(arg);
        const { db, table } = panel.ref;
        let name = arg?.name;
        if (name === undefined) {
          type Item = vscode.QuickPickItem & { view?: string; save?: boolean; reset?: boolean };
          const items: Item[] = [
            { label: '$(save) Save the current columns as a view…', save: true },
            { label: '$(discard) Default columns', description: 'all fields in schema order', reset: true },
            ...views.names(db, table).map((v) => ({
              label: v,
              description: v === panel.currentView ? 'current' : undefined,
              view: v,
              buttons: [{ iconPath: new vscode.ThemeIcon('trash'), tooltip: 'Delete' }],
            })),
          ];
          const qp = vscode.window.createQuickPick<Item>();
          qp.items = items;
          qp.placeholder = `Views of ${table}`;
          const picked = await new Promise<Item | undefined>((resolve) => {
            qp.onDidAccept(() => resolve(qp.selectedItems[0]));
            qp.onDidHide(() => resolve(undefined));
            qp.onDidTriggerItemButton(async (e) => {
              if (e.item.view) {
                await views.remove(db, table, e.item.view);
                qp.items = qp.items.filter((i) => i !== e.item);
              }
            });
            qp.show();
          });
          qp.dispose();
          if (!picked) return undefined;
          if (picked.save) return vscode.commands.executeCommand('datadigger.saveView', { panelKey: panel.key });
          if (picked.reset) {
            await panel.applyView(undefined, { ...EMPTY_LAYOUT });
            return '';
          }
          name = picked.view!;
        }
        if (!name) {
          await panel.applyView(undefined, { ...EMPTY_LAYOUT });
          return '';
        }
        const layout = views.get(db, table, name);
        if (!layout) throw new Error(`No view "${name}" for ${table}`);
        panel.reveal();
        await panel.applyView(name, layout);
        return name;
      }),
    ),
    vscode.commands.registerCommand(
      'datadigger.deleteView',
      wrap(async (arg?: PanelArg) => {
        const panel = panelOf(arg);
        const { db, table } = panel.ref;
        const name = arg?.name ?? (await vscode.window.showQuickPick(views.names(db, table), { placeHolder: `Delete a view of ${table}` }));
        if (!name) return undefined;
        await views.remove(db, table, name);
        return name;
      }),
    ),
    vscode.commands.registerCommand('datadigger.row.views', (arg?: PanelArg) => vscode.commands.executeCommand('datadigger.openView', { panelKey: arg?.panelKey })),

    // ---------------------------------------------------------------- compare
    vscode.commands.registerCommand(
      'datadigger.row.compare',
      wrap(async (arg?: PanelArg) => {
        const panel = panelOf(arg);
        const rowids = arg?.rowids ?? [];
        if (rowids.length !== 2) throw new Error('Select exactly two records to compare');
        const { db, table } = panel.ref;
        const [a, b] = await Promise.all(rowids.map((rowid) => panel.session.request<RecordValues>('query.getRecord', { db, table, rowid })));
        const fields = await panel.session.schema.fields(db, table);
        const left = docs.add(`${table}-${a.recid}`, recordText(fields, a.values));
        const right = docs.add(`${table}-${b.recid}`, recordText(fields, b.values));
        const diff = differences(a.values, b.values);
        await vscode.commands.executeCommand('vscode.diff', left, right, `${table}: recid ${a.recid} ↔ ${b.recid} (${diff.length} difference${diff.length === 1 ? '' : 's'})`, {
          preview: true,
        });
        return diff;
      }),
    ),
    vscode.commands.registerCommand('datadigger.row.queries', (arg?: PanelArg) => vscode.commands.executeCommand('datadigger.openSavedQuery', arg)),
    vscode.commands.registerCommand('datadigger.row.favourite', (arg?: PanelArg) => vscode.commands.executeCommand('datadigger.toggleFavourite', arg)),

    // ---------------------------------------------------------------- dig into table under the cursor
    vscode.commands.registerCommand(
      'datadigger.openTableAtCursor',
      wrap(async (arg?: { word?: string }) => {
        let word = arg?.word;
        if (!word) {
          const ed = vscode.window.activeTextEditor;
          if (!ed) throw new Error('No active editor');
          const range = ed.selection.isEmpty ? ed.document.getWordRangeAtPosition(ed.selection.active, /[\w\-#$%&]+(\.[\w\-#$%&]+){0,2}/) : ed.selection;
          word = range ? ed.document.getText(range).trim() : '';
        }
        if (!word) throw new Error('No table name at the cursor');
        const known: { db: string; table: string; sessionId: string }[] = [];
        const collect = async (list: ReturnType<SessionManager['list']>) => {
          for (const s of list) {
            await s.ensureStarted().catch(() => undefined);
            for (const d of s.databases().filter((x) => x.status?.connected)) {
              for (const t of await s.schema.tables(d.name)) known.push({ db: d.name, table: t.name, sessionId: s.id });
            }
          }
          return tableFromWord(word!, known) as (typeof known)[number] | undefined;
        };
        // the backends already running first: starting every project's session costs time (and licences)
        const all = sessions.list();
        const hit = (await collect(all.filter((s) => s.state === 'ready'))) ?? (await collect(all.filter((s) => s.state !== 'ready')));
        if (!hit) throw new Error(`'${word}' is not a table of a connected database`);
        logger.info(`dig into ${hit.db}.${hit.table}`);
        return vscode.commands.executeCommand('datadigger.openTable', { sessionId: hit.sessionId, db: hit.db, table: hit.table });
      }),
    ),
  ];
}
