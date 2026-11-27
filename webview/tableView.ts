import type { FromWebview, InitMessage, TableLayout, ToWebview } from '../src/data/messages';
import { EMPTY_LAYOUT } from '../src/data/messages';
import { SortSpec, toggleSort } from '../src/query/queryBuilder';
import type { QueryColumn, QueryRow } from '../src/query/types';
import { columnsFromFields } from '../src/data/columns';
import { Selection, aggregate, historyStep, isNumericType, moveField, rowsToTsv, setFormat, toggleHidden, visibleColumns } from './gridModel';

export interface HostApi {
  postMessage(msg: FromWebview): void;
  getState(): unknown;
  setState(state: unknown): void;
}

interface PersistedState {
  where: string;
  filters: Record<string, string>;
  sort: SortSpec[];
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
  };

  constructor(
    private readonly root: HTMLElement,
    private readonly host: HostApi,
  ) {
    const saved = host.getState() as PersistedState | undefined;
    if (saved) {
      this.filters = saved.filters ?? {};
      this.sort = saved.sort ?? [];
    }
    const query = h('textarea', {
      id: 'query',
      rows: 1,
      spellcheck: 'false',
      placeholder: 'WHERE clause, e.g.  country = "USA" and creditlimit > 1000   (Ctrl+Enter to run, ↑/↓ history)',
      'aria-label': 'Query (WHERE clause)',
      onkeydown: (e: Event) => this.onQueryKey(e as KeyboardEvent),
    });
    if (saved?.where) query.value = saved.where;
    const thead = h('thead');
    const tbody = h('tbody');
    const table = h('table', { id: 'data', role: 'grid', 'aria-label': 'Records' }, thead, tbody);
    const grid = h('div', { id: 'grid', tabindex: 0, onscroll: () => this.onScroll(), onkeydown: (e: Event) => this.onGridKey(e as KeyboardEvent) }, table);
    const status = h('span', { id: 'status', 'aria-live': 'polite' });
    const selection = h('span', { id: 'selection' });
    const error = h('div', { id: 'error', role: 'alert', hidden: true });
    const columnsPanel = h('div', { id: 'columnsPanel', hidden: true });
    const toolbar = h(
      'div',
      { id: 'toolbar' },
      h('button', { id: 'expand', title: 'Expand / collapse the query editor (Ctrl+↓ / Ctrl+↑)', 'aria-label': 'Expand query editor', onclick: () => this.toggleExpand() }, '⇕'),
      query,
      h('button', { id: 'run', className: 'primary', title: 'Run query (Ctrl+Enter)', onclick: () => this.run() }, 'Run'),
      h('button', { id: 'count', title: 'Count records', onclick: () => this.count() }, 'Count'),
      h('button', { id: 'clear', title: 'Clear query and filters (Shift+Del)', onclick: () => this.clearAll() }, 'Clear'),
      h('button', { id: 'columns', title: 'Show / hide / order columns and formats', onclick: () => this.toggleColumnsPanel() }, 'Columns'),
    );
    const footer = h('div', { id: 'footer' }, status, selection);
    root.replaceChildren(toolbar, error, columnsPanel, grid, footer);
    this.el = { query, status, error, grid, table, thead, tbody, columnsPanel, selection };
    this.updateStatus();
  }

  private persist(): void {
    this.host.setState({ where: this.el.query.value, filters: this.filters, sort: this.sort } satisfies PersistedState);
  }

  receive(msg: ToWebview): void {
    switch (msg.type) {
      case 'init':
        this.init = msg;
        this.layout = { ...EMPTY_LAYOUT, ...msg.layout };
        this.history = msg.history;
        if (msg.where) this.el.query.value = msg.where;
        this.columns = this.columnsFromInit(msg);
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
        this.persist();
        if (msg.run) this.run();
        break;
      case 'layout':
        this.layout = msg.layout;
        this.renderHeader();
        this.renderBody();
        break;
      case 'info':
        this.updateStatus(msg.message);
        break;
    }
  }

  private columnsFromInit(msg: InitMessage): QueryColumn[] {
    return columnsFromFields(msg.fields);
  }

  get visible(): QueryColumn[] {
    return visibleColumns(this.columns, this.layout);
  }

  // ---------------------------------------------------------------- actions
  run(): void {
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
    this.host.postMessage({ type: 'layout', layout });
    this.renderHeader();
    this.renderBody();
    if (!this.el.columnsPanel.hidden) this.renderColumnsPanel();
  }

  // ---------------------------------------------------------------- events
  private onQueryKey(e: KeyboardEvent): void {
    const q = this.el.query;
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
    } else {
      this.onRowKey?.(e);
    }
  }

  /** Extension point for editing shortcuts (phase 4) */
  onRowKey?: (e: KeyboardEvent) => void;
  /** Extension point for row double click (phase 4) */
  onRowOpen?: (index: number) => void;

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
      const v = row.d[idx[k]];
      const td = h('td', { className: isNumericType(cols[k].type) ? 'num' : undefined }, v ?? '');
      if (row.v[idx[k]] === null) td.classList.add('unknown');
      tr.append(td);
    }
    tr.addEventListener('click', (e) => {
      this.selection.click(i, e.ctrlKey || e.metaKey, e.shiftKey);
      this.refreshSelection();
    });
    tr.addEventListener('dblclick', () => this.onRowOpen?.(i));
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
    const allVisible = fields.every((f) => !hidden.has(f.field));
    this.el.columnsPanel.replaceChildren(
      h(
        'div',
        { className: 'panel-actions' },
        h('button', { onclick: () => this.updateLayout({ ...this.layout, hidden: allVisible ? fields.map((f) => f.field) : [] }) }, allVisible ? 'Hide all' : 'Show all'),
        h('button', { onclick: () => this.updateLayout({ ...EMPTY_LAYOUT }) }, 'Reset layout'),
        h('button', { onclick: () => this.toggleColumnsPanel(false) }, 'Close'),
      ),
      list,
    );
  }
}
