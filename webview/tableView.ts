import type { FromWebview, InitMessage, RowAction, TableLayout, ToWebview } from '../src/data/messages';
import { EMPTY_LAYOUT } from '../src/data/messages';
import { SortSpec, toggleSort } from '../src/query/queryBuilder';
import type { QueryColumn, QueryRow } from '../src/query/types';
import { columnsFromFields } from '../src/data/columns';
import { CompletionContext, CompletionItem, applyCompletion, completionContext, completions } from './completion';
import { Selection, aggregate, historyStep, isNumericType, moveField, rawText, rowsToTsv, setFormat, toggleHidden, visibleColumns } from './gridModel';

export interface HostApi {
  postMessage(msg: FromWebview): void;
  getState(): unknown;
  setState(state: unknown): void;
}

interface PersistedState {
  where: string;
  filters: Record<string, string>;
  sort: SortSpec[];
  /** raw values instead of the ABL-formatted ones */
  raw?: boolean;
}

type Attrs = Record<string, string | number | boolean | undefined | ((e: Event) => void)>;

/** Tiny hyperscript helper */
export function h<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Attrs = {}, ...children: (Node | string | undefined)[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === false) continue;
    if (typeof v === 'function') el.addEventListener(k.replace(/^on/, '').toLowerCase(), v as EventListener);
    else if (k === 'className') el.className = String(v);
    else if (k === 'text') el.textContent = String(v);
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  for (const c of children) if (c !== undefined) el.append(c);
  return el;
}

/** The table data view: query editor, grid with sort / filter row, infinite scroll, selection. */
export class TableView {
  init?: InitMessage;
  columns: QueryColumn[] = [];
  rows: QueryRow[] = [];
  layout: TableLayout = { ...EMPTY_LAYOUT };
  sort: SortSpec[] = [];
  filters: Record<string, string> = {};
  history: string[] = [];
  historyIndex = -1;
  done = true;
  busy = false;
  readonly selection = new Selection();
  private lastMs = 0;
  private total?: number;
  private draft = '';
  /** grid shows raw values (Formatted / Raw toggle) */
  raw = false;
  /** name of the applied view (undefined once the layout is changed) */
  viewName?: string;
  private filterTimer?: ReturnType<typeof setTimeout>;
  /** filter of the Columns panel (field name or label) */
  columnsFilter = '';
  private completion?: { ctx: CompletionContext; items: CompletionItem[]; index: number };

  readonly el: {
    query: HTMLTextAreaElement;
    status: HTMLElement;
    error: HTMLElement;
    grid: HTMLElement;
    table: HTMLTableElement;
    thead: HTMLTableSectionElement;
    tbody: HTMLTableSectionElement;
    columnsPanel: HTMLElement;
    selection: HTMLElement;
    completions: HTMLUListElement;
    raw: HTMLButtonElement;
    views: HTMLButtonElement;
  };

  constructor(
    private readonly root: HTMLElement,
    private readonly host: HostApi,
  ) {
    const saved = host.getState() as PersistedState | undefined;
    if (saved) {
      this.filters = saved.filters ?? {};
      this.sort = saved.sort ?? [];
      this.raw = !!saved.raw;
    }
    const query = h('textarea', {
      id: 'query',
      rows: 1,
      wrap: 'off',
      spellcheck: 'false',
      placeholder: 'WHERE clause, e.g.  country = "USA" and creditlimit > 1000   (Ctrl+Enter to run, ↑/↓ history)',
      'aria-label': 'Query (WHERE clause)',
      onkeydown: (e: Event) => this.onQueryKey(e as KeyboardEvent),
      oninput: () => {
        if (this.completion) this.openCompletion();
      },
      onblur: () => this.closeCompletion(),
    });
    const completionList = h('ul', { id: 'completions', role: 'listbox', 'aria-label': 'Completions', hidden: true });
    if (saved?.where) query.value = saved.where;
    const thead = h('thead');
    const tbody = h('tbody');
    const table = h('table', { id: 'data', role: 'grid', 'aria-label': 'Records' }, thead, tbody);
    const grid = h('div', { id: 'grid', tabindex: 0, onscroll: () => this.onScroll(), onkeydown: (e: Event) => this.onGridKey(e as KeyboardEvent) }, table);
    const status = h('span', { id: 'status', 'aria-live': 'polite' });
    const selection = h('span', { id: 'selection' });
    const error = h('div', { id: 'error', role: 'alert', hidden: true });
    const columnsPanel = h('div', { id: 'columnsPanel', hidden: true });
    const raw = h(
      'button',
      {
        id: 'raw',
        title: 'Show the raw values (numbers, ISO dates, true/false, ? for unknown) instead of the ABL-formatted ones',
        'aria-pressed': String(this.raw),
        onclick: () => this.toggleRaw(),
      },
      'Raw',
    );
    const views = h('button', { id: 'views', title: 'Named views: save / apply column sets', onclick: () => this.action('views') }, 'Views');
    const toolbar = h(
      'div',
      { id: 'toolbar' },
      h('button', { id: 'expand', title: 'Expand / collapse the query editor (Ctrl+↓ / Ctrl+↑)', 'aria-label': 'Expand query editor', onclick: () => this.toggleExpand() }, '⇕'),
      query,
      h('button', { id: 'run', className: 'primary', title: 'Run query (Ctrl+Enter)', onclick: () => this.run() }, 'Run'),
      h('button', { id: 'count', title: 'Count records', onclick: () => this.count() }, 'Count'),
      h('button', { id: 'clear', title: 'Clear query and filters (Shift+Del)', onclick: () => this.clearAll() }, 'Clear'),
      h('button', { id: 'columns', title: 'Show / hide / order columns and formats', onclick: () => this.toggleColumnsPanel() }, 'Columns'),
      views,
      raw,
      h('button', { id: 'queries', title: 'Saved queries (save / apply / delete)', onclick: () => this.action('queries') }, 'Queries'),
      h('button', { id: 'favourite', title: 'Add / remove the table from the favourites', 'aria-label': 'Toggle favourite', onclick: () => this.action('favourite') }, '★'),
      h('span', { className: 'sep' }),
      h('button', { id: 'view', title: 'View the selected record(s) (Enter)', onclick: () => this.action('view') }, 'View'),
      h('button', { id: 'compare', title: 'Compare two selected records', onclick: () => this.action('compare') }, 'Compare'),
      h('button', { id: 'edit', className: 'edit-only', title: 'Edit the selected record(s) (Enter)', onclick: () => this.action('edit') }, 'Edit'),
      h('button', { id: 'add', className: 'edit-only', title: 'Add a record (Ins)', onclick: () => this.action('add') }, 'Add'),
      h('button', { id: 'clone', className: 'edit-only', title: 'Clone the selected record (Shift+Ins)', onclick: () => this.action('clone') }, 'Clone'),
      h('button', { id: 'delete', className: 'edit-only danger', title: 'Delete the selected record(s) (Del)', onclick: () => this.action('delete') }, 'Delete'),
      h('span', { className: 'sep' }),
      h('button', { id: 'export', title: 'Export / dump records (Ctrl+S)', onclick: () => this.action('export') }, 'Export'),
      h('button', { id: 'generate', title: 'Generate ABL code for this table / query', onclick: () => this.action('generate') }, 'Code'),
      h('button', { id: 'import', className: 'edit-only', title: 'Load records from a CSV, JSON or .d file (Ctrl+L)', onclick: () => this.action('import') }, 'Load'),
    );
    const footer = h('div', { id: 'footer' }, status, selection);
    root.replaceChildren(toolbar, error, columnsPanel, grid, footer, completionList);
    root.addEventListener('keydown', (e) => {
      if (!e.altKey || e.ctrlKey) return;
      const k = e.key.toLowerCase();
      if (k === 'w') {
        e.preventDefault();
        this.el.query.focus();
      } else if (k === 'f') {
        e.preventDefault();
        this.el.thead.querySelector<HTMLInputElement>('input.filter')?.focus();
      } else if (k === 'g') {
        e.preventDefault();
        this.el.grid.focus();
      }
    });
    this.el = { query, status, error, grid, table, thead, tbody, columnsPanel, selection, completions: completionList, raw, views };
    this.root.classList.toggle('raw', this.raw);
    this.updateStatus();
  }

  private persist(): void {
    this.host.setState({ where: this.el.query.value, filters: this.filters, sort: this.sort, raw: this.raw } satisfies PersistedState);
  }

  receive(msg: ToWebview): void {
    switch (msg.type) {
      case 'init':
        this.init = msg;
        this.layout = { ...EMPTY_LAYOUT, ...msg.layout };
        this.setViewName(msg.view);
        this.history = msg.history;
        if (msg.where) this.el.query.value = msg.where;
        this.columns = this.columnsFromInit(msg);
        if (msg.filters && !Object.keys(this.filters).length) this.filters = { ...msg.filters };
        if (msg.accent) {
          this.root.style.setProperty('--dd-accent', msg.accent);
          this.root.classList.add('accent');
        }
        this.renderHeader();
        document.title = msg.title;
        this.root.classList.toggle('readonly', msg.readOnly);
        if (msg.autoRun) this.run();
        break;
      case 'result':
        this.showError();
        this.columns = msg.columns;
        if (!msg.append) {
          this.rows = msg.rows;
          this.selection.clear();
          this.total = undefined;
          this.renderHeader();
          this.renderBody();
          this.el.grid.scrollTop = 0;
        } else {
          const start = this.rows.length;
          this.rows = this.rows.concat(msg.rows);
          this.appendRows(start);
        }
        this.done = msg.done;
        this.lastMs = msg.ms;
        this.updateStatus();
        // keep filling until the grid can scroll
        queueMicrotask(() => this.onScroll());
        break;
      case 'count':
        this.total = msg.count;
        this.updateStatus(`counted in ${msg.ms} ms`);
        break;
      case 'busy':
        this.busy = msg.busy;
        this.root.classList.toggle('busy', msg.busy);
        this.updateStatus();
        break;
      case 'error':
        this.showError(msg.message, msg.field);
        break;
      case 'history':
        this.history = msg.history;
        this.historyIndex = -1;
        break;
      case 'insert':
        this.insertText(msg.text);
        break;
      case 'setQuery':
        this.el.query.value = msg.where;
        if (msg.filters) this.filters = { ...msg.filters };
        if (msg.sort) this.sort = [...msg.sort];
        if (msg.filters || msg.sort) this.renderHeader();
        this.persist();
        if (msg.run) this.run();
        break;
      case 'layout':
        this.layout = { ...EMPTY_LAYOUT, ...msg.layout };
        this.setViewName(msg.view);
        if (!this.el.columnsPanel.hidden) this.renderColumnsPanel();
        this.renderHeader();
        this.renderBody();
        break;
      case 'info':
        this.updateStatus(msg.message);
        break;
      case 'rowsChanged':
        this.applyRowChanges(msg.updated, msg.added, msg.removed);
        break;
    }
  }

  /** Updates rows in place after an edit, prepends added rows, removes deleted ones */
  applyRowChanges(updated: QueryRow[], added: QueryRow[], removed: string[]): void {
    const byId = new Map(updated.map((r) => [r.r, r]));
    const gone = new Set(removed);
    const selected = new Set(this.selectedRowids());
    this.rows = [...added, ...this.rows.filter((r) => !gone.has(r.r)).map((r) => byId.get(r.r) ?? r)];
    this.selection.clear();
    this.rows.forEach((r, i) => {
      if (selected.has(r.r) || added.some((a) => a.r === r.r)) this.selection.click(i, true, false);
    });
    this.renderBody();
    this.updateStatus(added.length ? `${added.length} added` : removed.length ? `${removed.length} deleted` : updated.length ? `${updated.length} updated` : undefined);
    this.updateSelectionInfo();
  }

  get readOnly(): boolean {
    return !!this.init?.readOnly;
  }

  /** Row action (handled by the extension: editor / delete confirmation) */
  action(action: RowAction): void {
    const always: RowAction[] = ['view', 'export', 'compare', 'queries', 'favourite', 'generate', 'views'];
    if (this.readOnly && !always.includes(action)) return;
    const noRows: RowAction[] = ['add', 'import', 'queries', 'favourite', 'generate', 'views'];
    const rowids = noRows.includes(action) ? [] : this.selectedRowids();
    if (action === 'compare' && rowids.length !== 2) {
      this.showError('Select exactly two records to compare');
      return;
    }
    if (![...noRows, 'export'].includes(action) && !rowids.length) {
      this.showError('Select one or more records first');
      return;
    }
    this.host.postMessage({ type: 'action', action, rowids });
  }

  private columnsFromInit(msg: InitMessage): QueryColumn[] {
    return columnsFromFields(msg.fields);
  }

  get visible(): QueryColumn[] {
    return visibleColumns(this.columns, this.layout);
  }

  // ---------------------------------------------------------------- actions
  run(): void {
    clearTimeout(this.filterTimer);
    this.filterTimer = undefined;
    this.persist();
    this.host.postMessage({ type: 'run', where: this.el.query.value, filters: { ...this.filters }, sort: [...this.sort] });
  }

  count(): void {
    this.host.postMessage({ type: 'count' });
  }

  more(): void {
    if (this.done || this.busy) return;
    this.busy = true;
    this.host.postMessage({ type: 'more' });
  }

  clearAll(): void {
    this.el.query.value = '';
    this.filters = {};
    for (const input of this.el.thead.querySelectorAll<HTMLInputElement>('input.filter')) {
      input.value = '';
      input.classList.remove('active');
    }
    this.run();
  }

  toggleExpand(force?: boolean): void {
    const expanded = force ?? !this.root.classList.contains('expanded');
    this.root.classList.toggle('expanded', expanded);
    this.el.query.rows = expanded ? 6 : 1;
    // one line: scroll horizontally instead of wrapping into half-visible lines
    this.el.query.wrap = expanded ? 'soft' : 'off';
  }

  insertText(text: string): void {
    const q = this.el.query;
    const start = q.selectionStart ?? q.value.length;
    const end = q.selectionEnd ?? q.value.length;
    const before = q.value.slice(0, start);
    const sep = before && !/\s$/.test(before) ? ' ' : '';
    q.value = before + sep + text + ' ' + q.value.slice(end);
    const pos = (before + sep + text + ' ').length;
    q.setSelectionRange(pos, pos);
    q.focus();
    this.persist();
  }

  sortBy(field: string, multi: boolean): void {
    this.sort = toggleSort(this.sort, field, multi);
    this.renderHeader();
    this.run();
  }

  setFilter(key: string, value: string): void {
    if (value.trim()) this.filters[key] = value;
    else delete this.filters[key];
  }

  copySelection(): void {
    const rows = this.selection.indexes().map((i) => this.rows[i]);
    if (!rows.length) return;
    this.host.postMessage({ type: 'copy', text: rowsToTsv(this.visible, this.columns, rows) });
  }

  selectedRowids(): string[] {
    return this.selection.indexes().map((i) => this.rows[i].r);
  }

  updateLayout(layout: TableLayout): void {
    this.layout = layout;
    this.setViewName(undefined);
    this.host.postMessage({ type: 'layout', layout });
    this.renderHeader();
    this.renderBody();
    if (!this.el.columnsPanel.hidden) this.renderColumnsPanel();
  }

  setViewName(name?: string): void {
    this.viewName = name;
    this.el.views.textContent = name ? `View: ${name}` : 'Views';
  }

  /** Formatted / Raw toggle */
  toggleRaw(force?: boolean): void {
    this.raw = force ?? !this.raw;
    this.el.raw.setAttribute('aria-pressed', String(this.raw));
    this.root.classList.toggle('raw', this.raw);
    this.persist();
    this.renderBody();
  }

  cellText(row: QueryRow, i: number): string {
    return this.raw ? rawText(row.v[i]) : (row.d[i] ?? '');
  }

  // ---------------------------------------------------------------- completion
  /** Opens (or refreshes) the completion list for the word at the caret */
  openCompletion(): void {
    const q = this.el.query;
    const caret = q.selectionStart ?? q.value.length;
    const ctx = completionContext(q.value, caret);
    const items = ctx ? completions(ctx.prefix, this.init?.fields ?? []) : [];
    if (!ctx || !items.length) {
      this.closeCompletion();
      return;
    }
    this.completion = { ctx, items, index: 0 };
    this.renderCompletion();
  }

  closeCompletion(): void {
    this.completion = undefined;
    this.el.completions.hidden = true;
    this.el.query.removeAttribute('aria-activedescendant');
  }

  acceptCompletion(index = this.completion?.index ?? 0): void {
    const c = this.completion;
    if (!c) return;
    const q = this.el.query;
    const caret = q.selectionStart ?? q.value.length;
    const r = applyCompletion(q.value, c.ctx, caret, c.items[index].label);
    q.value = r.text;
    q.setSelectionRange(r.caret, r.caret);
    this.closeCompletion();
    this.persist();
  }

  private renderCompletion(): void {
    const c = this.completion!;
    const list = this.el.completions;
    list.replaceChildren(
      ...c.items.map((it, i) =>
        h(
          'li',
          {
            id: `cmp-${i}`,
            role: 'option',
            className: `${it.kind}${i === c.index ? ' active' : ''}`,
            'aria-selected': String(i === c.index),
            onmousedown: (e: Event) => {
              e.preventDefault(); // keep the focus in the query editor
              this.acceptCompletion(i);
            },
          },
          h('span', { className: 'label', text: it.label }),
          h('span', { className: 'detail', text: it.detail ?? it.kind }),
        ),
      ),
    );
    list.hidden = false;
    const r = this.el.query.getBoundingClientRect();
    list.style.left = `${Math.round(r.left)}px`;
    list.style.top = `${Math.round(r.bottom + 2)}px`;
    this.el.query.setAttribute('aria-activedescendant', `cmp-${c.index}`);
    list.querySelector<HTMLElement>('li.active')?.scrollIntoView?.({ block: 'nearest' });
  }

  /** Keys of the open completion list; true when handled */
  private onCompletionKey(e: KeyboardEvent): boolean {
    const c = this.completion;
    if (!c) return false;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      c.index = (c.index + (e.key === 'ArrowDown' ? 1 : -1) + c.items.length) % c.items.length;
      this.renderCompletion();
    } else if ((e.key === 'Enter' && !e.ctrlKey && !e.metaKey) || e.key === 'Tab') {
      this.acceptCompletion();
    } else if (e.key === 'Escape') {
      this.closeCompletion();
    } else return false;
    e.preventDefault();
    return true;
  }

  // ---------------------------------------------------------------- events
  private onQueryKey(e: KeyboardEvent): void {
    const q = this.el.query;
    if (e.key === ' ' && e.ctrlKey) {
      e.preventDefault();
      this.openCompletion();
      return;
    }
    if (this.onCompletionKey(e)) return;
    const single = !this.root.classList.contains('expanded');
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey || single)) {
      e.preventDefault();
      this.run();
    } else if (e.key === 'Delete' && e.shiftKey) {
      e.preventDefault();
      this.clearAll();
    } else if (e.key === 'ArrowDown' && e.ctrlKey) {
      e.preventDefault();
      this.toggleExpand(true);
    } else if (e.key === 'ArrowUp' && e.ctrlKey) {
      e.preventDefault();
      this.toggleExpand(false);
    } else if ((e.key === 'ArrowUp' || e.key === 'ArrowDown' || e.key === 'PageUp' || e.key === 'PageDown') && single && this.history.length) {
      e.preventDefault();
      if (this.historyIndex === -1) this.draft = q.value;
      this.historyIndex = historyStep(this.historyIndex, e.key === 'ArrowUp' || e.key === 'PageUp' ? 1 : -1, this.history.length);
      q.value = this.historyIndex === -1 ? this.draft : this.history[this.historyIndex];
    }
  }

  private onGridKey(e: KeyboardEvent): void {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a') {
      e.preventDefault();
      this.selection.selectAll(this.rows.length);
      this.refreshSelection();
    } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'd') {
      e.preventDefault();
      this.selection.clear();
      this.refreshSelection();
    } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'c') {
      e.preventDefault();
      this.copySelection();
    } else if (e.key === 'Delete' && e.shiftKey) {
      e.preventDefault();
      this.clearAll();
    } else if (e.key === 'F5' || ((e.ctrlKey || e.metaKey) && e.key === 'Enter')) {
      e.preventDefault();
      this.run();
    } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
      e.preventDefault();
      this.action('export');
    } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'l') {
      e.preventDefault();
      this.action('import');
    } else if (['ArrowDown', 'ArrowUp', 'PageDown', 'PageUp', 'Home', 'End'].includes(e.key) && !e.altKey) {
      e.preventDefault();
      this.moveCursor(e.key, e.shiftKey);
    } else if (e.key === 'Insert') {
      e.preventDefault();
      this.action(e.shiftKey ? 'clone' : 'add');
    } else if (e.key === 'Delete') {
      e.preventDefault();
      this.action('delete');
    } else if (e.key === 'Enter') {
      e.preventDefault();
      this.action(this.readOnly ? 'view' : 'edit');
    }
  }

  private cursor = -1;

  /** Keyboard row navigation (Shift extends the selection) */
  moveCursor(key: string, extend: boolean): void {
    if (!this.rows.length) return;
    const page = Math.max(1, Math.floor(this.el.grid.clientHeight / 22) - 2);
    const selected = this.selection.indexes()[0];
    // without a current row, ArrowDown starts on the first row and the other keys move from it
    const cur = this.cursor >= 0 ? this.cursor : selected ?? (key === 'ArrowDown' ? -1 : 0);
    const delta: Record<string, number> = { ArrowDown: 1, ArrowUp: -1, PageDown: page, PageUp: -page };
    let next = key === 'Home' ? 0 : key === 'End' ? this.rows.length - 1 : cur + (delta[key] ?? 0);
    next = Math.max(0, Math.min(this.rows.length - 1, next));
    this.cursor = next;
    this.selection.click(next, false, extend);
    this.refreshSelection();
    const tr = this.el.tbody.querySelector<HTMLElement>(`tr[data-i="${next}"]`);
    tr?.scrollIntoView?.({ block: 'nearest' });
    tr?.setAttribute('aria-current', 'true');
    if (key === 'End' || next >= this.rows.length - 2) this.onScroll();
  }

  /** Double click: inline cell editor when enabled, otherwise the record editor */
  private onCellOpen(i: number, td: HTMLTableCellElement, col: QueryColumn): void {
    if (this.init?.inlineEdit && !this.readOnly && !['blob', 'clob', 'raw'].includes(col.type)) {
      this.startInlineEdit(i, td, col);
      return;
    }
    this.selection.click(i, false, false);
    this.refreshSelection();
    this.action(this.readOnly ? 'view' : 'edit');
  }

  startInlineEdit(i: number, td: HTMLTableCellElement, col: QueryColumn): HTMLInputElement {
    const row = this.rows[i];
    const idx = this.columns.findIndex((c) => c.key === col.key);
    const original = row.v[idx];
    const input = h('input', { className: 'inline', 'aria-label': `Edit ${col.key}` });
    input.value = original === null || original === undefined ? '?' : typeof original === 'boolean' ? (original ? 'yes' : 'no') : String(original);
    td.replaceChildren(input);
    input.focus();
    input.select();
    let done = false;
    const finish = (commit: boolean) => {
      if (done) return;
      done = true;
      td.textContent = this.cellText(row, idx);
      if (commit && input.value !== td.dataset.orig) this.host.postMessage({ type: 'inlineEdit', rowid: row.r, key: col.key, value: input.value, original });
    };
    td.dataset.orig = input.value;
    input.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter') finish(true);
      else if (e.key === 'Escape') finish(false);
    });
    input.addEventListener('blur', () => finish(false));
    return input;
  }

  private onScroll(): void {
    const g = this.el.grid;
    if (!this.done && !this.busy && g.scrollTop + g.clientHeight >= g.scrollHeight - 150) this.more();
  }

  // ---------------------------------------------------------------- rendering
  renderHeader(): void {
    const cols = this.visible;
    const sortIndex = new Map(this.sort.map((s, i) => [s.field, { ...s, n: i + 1 }]));
    const header = h('tr', { className: 'labels' });
    const filterRow = h('tr', { className: 'filters' });
    for (const c of cols) {
      const s = c.index <= 1 ? sortIndex.get(c.field) : undefined;
      const arrow = s ? (s.desc ? ' ▼' : ' ▲') + (this.sort.length > 1 ? s.n : '') : '';
      const width = this.layout.widths[c.key];
      const th: HTMLTableCellElement = h(
        'th',
        {
          title: `${c.key} — ${c.type} ${c.format}${c.label ? '\n' + c.label : ''}\nClick to sort, Shift+click to add a sort`,
          'data-key': c.key,
          'aria-sort': s ? (s.desc ? 'descending' : 'ascending') : undefined,
          style: width ? `width:${width}px;min-width:${width}px;max-width:${width}px` : undefined,
          className: isNumericType(c.type) ? 'num' : undefined,
        },
        h('span', {
          className: 'label',
          text: (c.label && c.label !== c.field ? c.label : c.key) + arrow,
          onclick: (e: Event) => {
            if (c.type === 'blob' || c.type === 'clob') return;
            this.sortBy(c.field, (e as MouseEvent).shiftKey);
          },
        }),
        h('span', { className: 'resizer', onmousedown: (e: Event) => this.startResize(e as MouseEvent, c.key, th) }),
      );
      header.append(th);
      const input = h('input', {
        className: 'filter' + (this.filters[c.key] ? ' active' : ''),
        'data-key': c.key,
        placeholder: c.type === 'character' ? 'begins…' : '=',
        'aria-label': `Filter ${c.key}`,
        value: this.filters[c.key] ?? '',
        oninput: (e: Event) => {
          const t = e.target as HTMLInputElement;
          this.setFilter(c.key, t.value);
          t.classList.toggle('active', !!t.value.trim());
          const delay = this.init?.filterDelay ?? 0;
          if (delay > 0) {
            clearTimeout(this.filterTimer);
            this.filterTimer = setTimeout(() => this.run(), delay);
          }
        },
        onkeydown: (e: Event) => {
          const k = e as KeyboardEvent;
          if (k.key === 'Enter') {
            k.preventDefault();
            this.run();
          } else if (k.key === 'Delete' && k.shiftKey) {
            k.preventDefault();
            this.clearAll();
          }
        },
      });
      filterRow.append(h('th', {}, input));
    }
    this.el.thead.replaceChildren(header, filterRow);
  }

  private rowElement(i: number, cols: QueryColumn[], idx: number[]): HTMLTableRowElement {
    const row = this.rows[i];
    const tr = h('tr', {
      'data-i': i,
      'aria-selected': this.selection.has(i) ? 'true' : 'false',
      className: this.selection.has(i) ? 'selected' : undefined,
    });
    for (let k = 0; k < cols.length; k++) {
      const td = h('td', { className: isNumericType(cols[k].type) ? 'num' : undefined }, this.cellText(row, idx[k]));
      if (row.v[idx[k]] === null) td.classList.add('unknown');
      const col = cols[k];
      td.addEventListener('dblclick', (e) => {
        e.stopPropagation();
        this.onCellOpen(i, td, col);
      });
      tr.append(td);
    }
    tr.addEventListener('click', (e) => {
      this.selection.click(i, e.ctrlKey || e.metaKey, e.shiftKey);
      this.refreshSelection();
    });
    return tr;
  }

  renderBody(): void {
    const cols = this.visible;
    const idx = cols.map((c) => this.columns.findIndex((a) => a.key === c.key));
    const frag = document.createDocumentFragment();
    for (let i = 0; i < this.rows.length; i++) frag.append(this.rowElement(i, cols, idx));
    this.el.tbody.replaceChildren(frag);
    if (!this.rows.length) {
      this.el.tbody.append(h('tr', { className: 'empty' }, h('td', { colspan: Math.max(1, cols.length), text: this.busy ? 'Loading…' : 'No records' })));
    }
  }

  private appendRows(start: number): void {
    const cols = this.visible;
    const idx = cols.map((c) => this.columns.findIndex((a) => a.key === c.key));
    const frag = document.createDocumentFragment();
    for (let i = start; i < this.rows.length; i++) frag.append(this.rowElement(i, cols, idx));
    this.el.tbody.querySelector('tr.empty')?.remove();
    this.el.tbody.append(frag);
  }

  refreshSelection(): void {
    for (const tr of this.el.tbody.querySelectorAll<HTMLTableRowElement>('tr[data-i]')) {
      const sel = this.selection.has(Number(tr.dataset.i));
      tr.classList.toggle('selected', sel);
      tr.setAttribute('aria-selected', String(sel));
    }
    this.updateSelectionInfo();
  }

  updateSelectionInfo(): void {
    const n = this.selection.size;
    if (!n) {
      this.el.selection.textContent = '';
      return;
    }
    const rows = this.selection.indexes().map((i) => this.rows[i]);
    const parts = [`${n} selected`];
    // aggregates of the first numeric visible column with values (DataDigger shows total/min/max/avg)
    if (n > 1) {
      for (const c of this.visible) {
        if (!isNumericType(c.type)) continue;
        const a = aggregate(rows, this.columns.findIndex((x) => x.key === c.key));
        if (a) {
          const f = (x: number) => (Number.isInteger(x) ? String(x) : x.toFixed(2));
          parts.push(`${c.key}: Σ ${f(a.sum)} · min ${f(a.min)} · max ${f(a.max)} · avg ${f(a.avg)}`);
          break;
        }
      }
    }
    this.el.selection.textContent = parts.join('  ·  ');
  }

  updateStatus(extra?: string): void {
    const n = this.rows.length;
    const parts = [this.busy ? 'Loading…' : `${n} record${n === 1 ? '' : 's'}${this.done ? '' : ' (scroll for more)'}`];
    if (this.total !== undefined) parts.push(`total ${this.total}`);
    if (this.lastMs) parts.push(`${this.lastMs} ms`);
    if (extra) parts.push(extra);
    this.el.status.textContent = parts.join(' · ');
  }

  showError(message?: string, field?: string): void {
    this.el.error.hidden = !message;
    this.el.error.textContent = message ?? '';
    for (const input of this.el.thead.querySelectorAll<HTMLInputElement>('input.filter')) {
      const bad = !!field && this.columns.find((c) => c.key === input.dataset.key)?.field === field;
      input.classList.toggle('invalid', bad);
    }
  }

  private startResize(e: MouseEvent, key: string, th: HTMLElement): void {
    e.preventDefault();
    e.stopPropagation();
    const startX = e.clientX;
    const startW = th.getBoundingClientRect().width;
    const move = (ev: MouseEvent) => {
      const w = Math.max(40, Math.round(startW + ev.clientX - startX));
      th.style.width = th.style.minWidth = th.style.maxWidth = `${w}px`;
    };
    const up = () => {
      document.removeEventListener('mousemove', move);
      document.removeEventListener('mouseup', up);
      const w = Math.round(th.getBoundingClientRect().width) || parseInt(th.style.width, 10);
      this.updateLayout({ ...this.layout, widths: { ...this.layout.widths, [key]: w } });
    };
    document.addEventListener('mousemove', move);
    document.addEventListener('mouseup', up);
  }

  // ---------------------------------------------------------------- columns panel
  toggleColumnsPanel(force?: boolean): void {
    const show = force ?? this.el.columnsPanel.hidden;
    this.el.columnsPanel.hidden = !show;
    if (show) this.renderColumnsPanel();
  }

  /** Fields of the Columns panel matching its filter */
  private columnsPanelMatches(c: QueryColumn): boolean {
    const f = this.columnsFilter.trim().toLowerCase();
    return !f || c.field.toLowerCase().includes(f) || (!!c.label && c.label.toLowerCase().includes(f));
  }

  private applyColumnsFilter(): void {
    let shown = 0;
    for (const li of this.el.columnsPanel.querySelectorAll<HTMLLIElement>('li[data-field]')) {
      const c = this.columns.find((x) => x.field === li.dataset.field);
      li.hidden = !!c && !this.columnsPanelMatches(c);
      if (!li.hidden) shown++;
    }
    const none = this.el.columnsPanel.querySelector<HTMLElement>('.no-match');
    if (none) none.hidden = shown > 0;
    const hidden = new Set(this.layout.hidden);
    const anyShown = this.columns.some((c) => this.columnsPanelMatches(c) && !hidden.has(c.field));
    const toggle = this.el.columnsPanel.querySelector<HTMLButtonElement>('#toggleAll');
    if (toggle) toggle.textContent = anyShown ? 'Hide all' : 'Show all';
  }

  renderColumnsPanel(): void {
    const fields = [...new Map(visibleColumns(this.columns, { ...this.layout, hidden: [] }).map((c) => [c.field, c])).values()];
    const hidden = new Set(this.layout.hidden);
    const list = h('ul', { role: 'list' });
    for (const c of fields) {
      list.append(
        h(
          'li',
          { 'data-field': c.field },
          h('input', {
            type: 'checkbox',
            checked: !hidden.has(c.field),
            'aria-label': `Show ${c.field}`,
            onchange: (e: Event) => this.updateLayout(toggleHidden(this.layout, c.field, !(e.target as HTMLInputElement).checked)),
          }),
          h('span', { className: 'name', text: c.field }),
          h('input', {
            className: 'format',
            value: this.layout.formats[c.field] ?? '',
            placeholder: c.format,
            title: 'Display format override',
            'aria-label': `Format of ${c.field}`,
            onchange: (e: Event) => this.updateLayout(setFormat(this.layout, c.field, (e.target as HTMLInputElement).value)),
          }),
          h('button', { title: 'Move up', 'aria-label': `Move ${c.field} up`, onclick: () => this.updateLayout(moveField(this.columns, this.layout, c.field, -1)) }, '↑'),
          h('button', { title: 'Move down', 'aria-label': `Move ${c.field} down`, onclick: () => this.updateLayout(moveField(this.columns, this.layout, c.field, 1)) }, '↓'),
        ),
      );
    }
    // Hide all / Show all act on the fields matching the filter
    const scope = () => fields.filter((f) => this.columnsPanelMatches(f)).map((f) => f.field);
    const search = h('input', {
      type: 'search',
      id: 'columnsFilter',
      className: 'format',
      placeholder: 'Filter fields…',
      'aria-label': 'Filter fields',
      value: this.columnsFilter,
      oninput: (e: Event) => {
        this.columnsFilter = (e.target as HTMLInputElement).value;
        this.applyColumnsFilter();
      },
      onkeydown: (e: Event) => {
        if ((e as KeyboardEvent).key === 'Escape' && this.columnsFilter) {
          e.stopPropagation();
          this.columnsFilter = '';
          (e.target as HTMLInputElement).value = '';
          this.applyColumnsFilter();
        }
      },
    });
    const toggleAll = () => {
      const s = new Set(scope());
      const anyShown = [...s].some((f) => !hidden.has(f));
      const others = this.layout.hidden.filter((f) => !s.has(f));
      this.updateLayout({ ...this.layout, hidden: anyShown ? [...others, ...s] : others });
    };
    this.el.columnsPanel.replaceChildren(
      h(
        'div',
        { className: 'panel-actions' },
        search,
        h('button', { id: 'toggleAll', onclick: toggleAll }, 'Hide all'),
        h('button', { onclick: () => this.updateLayout({ ...EMPTY_LAYOUT }) }, 'Reset layout'),
        h('button', { onclick: () => this.toggleColumnsPanel(false) }, 'Close'),
      ),
      list,
      h('div', { className: 'no-match', hidden: true, text: 'No field matches the filter' }),
    );
    this.applyColumnsFilter();
  }
}
