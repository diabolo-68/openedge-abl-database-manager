/**
 * Database log viewer (webview). Virtual-scrolled table of .lg entries with filters, follow mode, highlight rules,
 * configurable columns and font. The extension keeps the entries and sends pages (src/logs/logPanel.ts).
 */
import { DEFAULT_HIGHLIGHT_COLOR, HIGHLIGHT_PRESET_COLORS, HighlightRule, Highlighter, isValidHexColor, contrastingTextColor } from '../src/logs/highlight';
import {
  DEFAULT_LOG_FONT_SIZE,
  LOG_COLUMN_LABELS,
  LogColumn,
  LogEntry,
  LogFilters,
  LogViewOptions,
  MAX_LOG_FONT_SIZE,
  MIN_LOG_FONT_SIZE,
  normalizeLogColumns,
  normalizeLogViewOptions,
  regexError,
} from '../src/logs/logParser';
import { FromLog, LOG_PAGE_SIZE, LogDatabase, ToLog } from '../src/logs/messages';
import { h } from './tableView';

export interface LogHost {
  postMessage(msg: FromLog): void;
}

const SEVERITY: Record<string, string> = { I: 'Information', W: 'Warning', F: 'Fatal' };
/** rows kept above the visible ones when a page is requested */
const BUFFER_ROWS = 50;

export class LogView {
  columns: LogColumn[] = normalizeLogColumns(undefined);
  view: LogViewOptions = normalizeLogViewOptions(undefined);
  rules: HighlightRule[] = [];
  follow = true;
  /** entries of the loaded page */
  page: LogEntry[] = [];
  start = 0;
  total = 0;
  filtered = 0;
  pendingNew = 0;
  selected?: LogEntry;
  private highlighter = new Highlighter([]);
  private filterTimer?: ReturnType<typeof setTimeout>;
  private scrollTimer?: ReturnType<typeof setTimeout>;

  readonly el: {
    db: HTMLSelectElement;
    follow: HTMLButtonElement;
    badge: HTMLButtonElement;
    count: HTMLElement;
    file: HTMLElement;
    level: HTMLSelectElement;
    process: HTMLSelectElement;
    pid: HTMLSelectElement;
    msgNum: HTMLInputElement;
    search: HTMLInputElement;
    regex: HTMLInputElement;
    error: HTMLElement;
    header: HTMLElement;
    scroll: HTMLElement;
    spacer: HTMLElement;
    rows: HTMLElement;
    detail: HTMLElement;
    columnsPanel: HTMLElement;
    fontPanel: HTMLElement;
    dialog: HTMLElement;
    compact: HTMLButtonElement;
  };

  constructor(
    private readonly root: HTMLElement,
    private readonly host: LogHost,
  ) {
    const filter = () => this.sendFilters();
    const db = h('select', { id: 'logDb', 'aria-label': 'Database', onchange: (e: Event) => this.host.postMessage({ type: 'select', file: (e.target as HTMLSelectElement).value }) });
    const follow = h('button', { id: 'follow', title: 'Keep the newest entries in view', onclick: () => this.setFollow(!this.follow, true) }, 'Follow');
    const badge = h('button', { id: 'newBadge', className: 'badge', hidden: true, title: 'Show the new entries', onclick: () => this.setFollow(true, true) });
    const count = h('span', { id: 'logCount', className: 'muted' });
    const file = h('span', { id: 'logFile', className: 'muted' });
    const compact = h('button', { id: 'compact', title: 'Compact rows', 'aria-pressed': 'false', onclick: () => this.applyView({ ...this.view, compact: !this.view.compact }, true) }, 'Compact');
    const level = h(
      'select',
      { id: 'filterLevel', 'aria-label': 'Level', onchange: filter },
      h('option', { value: '' }, 'All levels'),
      h('option', { value: 'warning' }, 'Warnings & errors'),
      h('option', { value: 'error' }, 'Errors'),
    );
    const process = h('select', { id: 'filterProcess', 'aria-label': 'Process', onchange: filter }, h('option', { value: '' }, 'All processes'));
    const pid = h('select', { id: 'filterPid', 'aria-label': 'PID', onchange: filter }, h('option', { value: '' }, 'All PIDs'));
    const msgNum = h('input', { id: 'filterMsg', placeholder: 'Msg #', 'aria-label': 'Message number', size: 7, oninput: () => this.debounceFilters() });
    const search = h('input', { id: 'filterSearch', type: 'search', placeholder: 'Search…', 'aria-label': 'Search', oninput: () => this.debounceFilters() });
    const regex = h('input', { id: 'filterRegex', type: 'checkbox', 'aria-label': 'Regular expression', onchange: filter });
    const error = h('div', { id: 'logError', role: 'alert', hidden: true });
    const header = h('div', { id: 'logHeader', className: 'log-row log-header', role: 'row' });
    const spacer = h('div', { id: 'logSpacer' });
    const rows = h('div', { id: 'logRows', role: 'rowgroup' });
    spacer.append(rows);
    const scroll = h('div', { id: 'logScroll', tabindex: 0, role: 'grid', 'aria-label': 'Log entries', onscroll: () => this.onScroll() }, spacer);
    const detail = h('div', { id: 'logDetail', hidden: true });
    const columnsPanel = h('div', { id: 'logColumns', className: 'popup', hidden: true });
    const fontPanel = h('div', { id: 'logFont', className: 'popup', hidden: true });
    const dialog = h('div', { id: 'logHighlights', className: 'popup dialog', role: 'dialog', 'aria-label': 'Highlights', hidden: true });

    rows.addEventListener('click', (e) => this.onRowClick(e as MouseEvent));
    rows.addEventListener('dblclick', (e) => {
      const entry = this.entryAt(e.target);
      if (entry) this.host.postMessage({ type: 'openInEditor', line: entry.line });
    });

    const toolbar = h(
      'div',
      { id: 'toolbar' },
      db,
      follow,
      badge,
      h('button', { id: 'refresh', title: 'Reload the logfile', onclick: () => this.host.postMessage({ type: 'refresh' }) }, 'Reload'),
      h('button', { id: 'openEditor', title: 'Open the .lg file in an editor', onclick: () => this.host.postMessage({ type: 'openInEditor', line: this.selected?.line }) }, 'Open in Editor'),
      h('span', { className: 'sep' }),
      h('button', { id: 'highlights', title: 'Highlight rules', onclick: () => this.openHighlights() }, 'Highlights'),
      h('button', { id: 'columnsBtn', title: 'Show, hide and order the columns', onclick: () => this.togglePopup(this.el.columnsPanel, () => this.renderColumnsPanel()) }, 'Columns'),
      compact,
      h('button', { id: 'fontBtn', title: 'Font', onclick: () => this.togglePopup(this.el.fontPanel, () => this.renderFontPanel()) }, 'Font'),
      h('span', { className: 'grow' }),
      count,
      file,
    );
    const filters = h('div', { id: 'logFilters' }, level, process, pid, msgNum, search, h('label', { className: 'check' }, regex, ' Regex'));
    root.replaceChildren(toolbar, filters, error, header, scroll, detail, columnsPanel, fontPanel, dialog);
    this.el = { db, follow, badge, count, file, level, process, pid, msgNum, search, regex, error, header, scroll, spacer, rows, detail, columnsPanel, fontPanel, dialog, compact };
    this.applyView(this.view, false);
    this.renderHeader();
    this.updateFollowButton();
  }

  // ---------------------------------------------------------------- messages
  receive(msg: ToLog): void {
    switch (msg.type) {
      case 'init':
        this.columns = normalizeLogColumns(msg.columns);
        this.rules = msg.rules;
        this.highlighter = new Highlighter(this.rules);
        this.follow = msg.follow;
        this.applyView(normalizeLogViewOptions(msg.view), false);
        this.renderHeader();
        this.updateFollowButton();
        break;
      case 'databases':
        this.renderDatabases(msg.list, msg.selected);
        break;
      case 'reset':
        this.page = [];
        this.start = 0;
        this.total = 0;
        this.filtered = 0;
        this.selected = undefined;
        this.el.detail.hidden = true;
        this.resetBadge();
        this.render();
        break;
      case 'loading':
        this.el.count.textContent = 'Loading…';
        break;
      case 'page':
        this.page = msg.entries;
        this.start = msg.start;
        this.total = msg.total;
        this.filtered = msg.filtered;
        this.render();
        if (msg.scrollToEnd) this.scrollToEnd();
        break;
      case 'appended':
        this.total = msg.total;
        this.filtered = msg.filtered;
        if (this.follow) {
          this.resetBadge();
          this.host.postMessage({ type: 'page', start: Math.max(0, this.filtered - LOG_PAGE_SIZE) });
          this.updateCount();
          this.sizeSpacer();
          this.scrollToEnd();
        } else {
          if (msg.added) this.showBadge(msg.added);
          this.updateCount();
          this.sizeSpacer();
        }
        break;
      case 'file':
        this.el.file.textContent = msg.text;
        this.el.file.title = msg.title;
        break;
      case 'filterOptions':
        this.fillSelect(this.el.process, msg.processes);
        this.fillSelect(this.el.pid, msg.pids);
        break;
      case 'error':
        this.el.error.textContent = msg.message;
        this.el.error.hidden = !msg.message;
        break;
      case 'regexError':
        this.el.search.classList.toggle('invalid', !!msg.message);
        this.el.search.title = msg.message;
        break;
      case 'rules':
        this.rules = msg.rules;
        this.highlighter = new Highlighter(this.rules);
        this.render();
        break;
      case 'columns':
        this.columns = normalizeLogColumns(msg.columns);
        this.renderHeader();
        this.render();
        if (!this.el.columnsPanel.hidden) this.renderColumnsPanel();
        break;
    }
  }

  // ---------------------------------------------------------------- filters
  filters(): LogFilters {
    const level = this.el.level.value;
    return {
      level: level === 'error' || level === 'warning' ? level : undefined,
      process: this.el.process.value || undefined,
      pid: this.el.pid.value || undefined,
      messageNumber: this.el.msgNum.value.trim() || undefined,
      searchText: this.el.search.value.trim() || undefined,
      searchRegex: this.el.regex.checked,
    };
  }

  sendFilters(): void {
    clearTimeout(this.filterTimer);
    const f = this.filters();
    // an invalid regex is reported here, without a round trip
    const err = f.searchRegex && f.searchText ? regexError(f.searchText) : undefined;
    this.el.search.classList.toggle('invalid', !!err);
    this.el.search.title = err ?? '';
    if (err) return;
    this.host.postMessage({ type: 'filter', filters: f });
  }

  private debounceFilters(): void {
    clearTimeout(this.filterTimer);
    this.filterTimer = setTimeout(() => this.sendFilters(), 250);
  }

  private fillSelect(select: HTMLSelectElement, values: string[]): void {
    const current = select.value;
    while (select.options.length > 1) select.remove(1);
    for (const v of values) select.append(h('option', { value: v }, v));
    select.value = values.includes(current) ? current : '';
  }

  private renderDatabases(list: LogDatabase[], selected: string): void {
    this.el.db.replaceChildren(...list.map((d) => h('option', { value: d.file, title: d.file, selected: d.file === selected }, d.label)));
    this.el.db.value = selected;
  }

  // ---------------------------------------------------------------- follow
  setFollow(on: boolean, scroll: boolean): void {
    this.follow = on;
    this.updateFollowButton();
    this.host.postMessage({ type: 'follow', follow: on });
    if (on) {
      this.resetBadge();
      if (scroll) {
        this.host.postMessage({ type: 'page', start: Math.max(0, this.filtered - LOG_PAGE_SIZE) });
        this.scrollToEnd();
      }
    }
  }

  private updateFollowButton(): void {
    this.el.follow.setAttribute('aria-pressed', String(this.follow));
  }

  private showBadge(n: number): void {
    this.pendingNew += n;
    this.el.badge.textContent = `${this.pendingNew} new ↓`;
    this.el.badge.hidden = false;
  }

  private resetBadge(): void {
    this.pendingNew = 0;
    this.el.badge.hidden = true;
  }

  // ---------------------------------------------------------------- virtual scrolling
  get rowHeight(): number {
    return this.view.fontSize + (this.view.compact ? 6 : 12);
  }

  private nearBottom(): boolean {
    const s = this.el.scroll;
    return s.scrollTop + s.clientHeight >= s.scrollHeight - this.rowHeight * 5;
  }

  private scrollToEnd(): void {
    const s = this.el.scroll;
    s.scrollTop = s.scrollHeight;
  }

  private onScroll(): void {
    clearTimeout(this.scrollTimer);
    this.scrollTimer = setTimeout(() => {
      const near = this.nearBottom();
      if (this.follow && !near) this.setFollow(false, false);
      if (near && this.pendingNew) this.resetBadge();
      const visible = Math.floor(this.el.scroll.scrollTop / this.rowHeight);
      const needed = Math.max(0, visible - BUFFER_ROWS);
      const shown = Math.ceil(this.el.scroll.clientHeight / this.rowHeight);
      if (needed < this.start || visible + shown > this.start + this.page.length) {
        if (this.start + this.page.length < this.filtered || needed < this.start) this.host.postMessage({ type: 'page', start: needed });
      }
    }, 80);
  }

  // ---------------------------------------------------------------- rendering
  get visibleColumns(): LogColumn[] {
    return this.columns.filter((c) => c.visible);
  }

  private gridTemplate(): string {
    return this.visibleColumns.map((c) => (c.id === 'message' ? `minmax(${c.width}px, 1fr)` : `${c.width}px`)).join(' ');
  }

  private minWidth(): number {
    return this.visibleColumns.reduce((n, c) => n + c.width, 0);
  }

  renderHeader(): void {
    this.el.header.style.gridTemplateColumns = this.gridTemplate();
    this.el.header.style.minWidth = `${this.minWidth()}px`;
    this.el.header.replaceChildren(
      ...this.visibleColumns.map((c) =>
        h(
          'div',
          { role: 'columnheader', 'data-col': c.id },
          LOG_COLUMN_LABELS[c.id],
          h('span', { className: 'resizer', onmousedown: (e: Event) => this.startResize(e as MouseEvent, c.id) }),
        ),
      ),
    );
  }

  private sizeSpacer(): void {
    this.el.spacer.style.height = `${this.filtered * this.rowHeight}px`;
    this.el.spacer.style.minWidth = `${this.minWidth()}px`;
  }

  private updateCount(): void {
    this.el.count.textContent = this.total === this.filtered ? `${this.total.toLocaleString()} entries` : `${this.filtered.toLocaleString()} of ${this.total.toLocaleString()} entries`;
  }

  render(): void {
    this.sizeSpacer();
    this.updateCount();
    const rows = this.el.rows;
    rows.style.transform = `translateY(${this.start * this.rowHeight}px)`;
    rows.style.minWidth = `${this.minWidth()}px`;
    const template = this.gridTemplate();
    rows.replaceChildren(...this.page.map((e, i) => this.row(e, this.start + i, template)));
    if (!this.page.length) rows.append(h('div', { className: 'log-empty muted', text: this.total ? 'No entry matches the filters' : 'No entries' }));
  }

  private row(e: LogEntry, index: number, template: string): HTMLElement {
    const r = h('div', {
      className: `log-row level-${e.level}${this.selected?.line === e.line ? ' selected' : ''}`,
      role: 'row',
      'data-index': index,
      'aria-selected': String(this.selected?.line === e.line),
    });
    r.style.gridTemplateColumns = template;
    const line = this.highlighter.size ? this.highlighter.line(e) : undefined;
    if (line) {
      r.style.background = line.color;
      r.style.color = line.textColor;
    }
    for (const c of this.visibleColumns) r.append(this.cell(c.id, e));
    return r;
  }

  private cell(id: LogColumn['id'], e: LogEntry): HTMLElement {
    switch (id) {
      case 'lineNumber':
        return h('div', { className: 'num', role: 'gridcell' }, String(e.line));
      case 'timestamp':
        return h('div', { role: 'gridcell' }, e.timestamp);
      case 'pid':
        return h('div', { role: 'gridcell' }, e.pid);
      case 'tid':
        return h('div', { role: 'gridcell' }, e.tid);
      case 'severity':
        return h('div', { className: 'sev', role: 'gridcell', title: SEVERITY[e.severity] ?? '' }, e.severity);
      case 'process':
        return h('div', { role: 'gridcell' }, e.process);
      case 'messageNumber':
        return e.messageNumber
          ? h('div', { className: 'msgnum', role: 'gridcell', 'data-msg': e.messageNumber, title: `Filter by message ${e.messageNumber}` }, `(${e.messageNumber})`)
          : h('div', { role: 'gridcell' });
      case 'message': {
        const cell = h('div', { className: 'message', role: 'gridcell', title: e.message });
        let pos = 0;
        for (const r of this.highlighter.size ? this.highlighter.ranges(e.message) : []) {
          if (r.start > pos) cell.append(e.message.slice(pos, r.start));
          const span = h('span', { className: 'hl' }, e.message.slice(r.start, r.end));
          span.style.background = r.color;
          span.style.color = r.textColor;
          cell.append(span);
          pos = r.end;
        }
        if (pos < e.message.length) cell.append(e.message.slice(pos));
        return cell;
      }
    }
  }

  private entryAt(target: EventTarget | null): LogEntry | undefined {
    const row = (target as HTMLElement | null)?.closest?.('.log-row[data-index]') as HTMLElement | null;
    return row ? this.page[Number(row.dataset.index) - this.start] : undefined;
  }

  private onRowClick(e: MouseEvent): void {
    const num = (e.target as HTMLElement).closest?.('.msgnum') as HTMLElement | null;
    if (num?.dataset.msg) {
      this.el.msgNum.value = num.dataset.msg;
      this.sendFilters();
      return;
    }
    const entry = this.entryAt(e.target);
    if (!entry) return;
    this.selected = entry;
    this.showDetail(entry);
    this.render();
  }

  showDetail(e: LogEntry): void {
    const fields: [string, string][] = (
      [
        ['Timestamp', e.timestamp],
        ['Process', e.process],
        ['PID / TID', e.pid ? `${e.pid} / ${e.tid}` : ''],
        ['Severity', SEVERITY[e.severity] ?? ''],
        ['Message #', e.messageNumber],
      ] as [string, string][]
    ).filter((f) => f[1]);
    this.el.detail.replaceChildren(
      h(
        'div',
        { className: 'detail-head' },
        h('strong', { text: `Line ${e.line}` }),
        h(
          'button',
          {
            id: 'detailMsg',
            disabled: !e.messageNumber,
            onclick: () => {
              this.el.msgNum.value = e.messageNumber;
              this.sendFilters();
            },
          },
          'Filter by message #',
        ),
        h(
          'button',
          {
            id: 'detailPid',
            disabled: !e.pid,
            onclick: () => {
              if (![...this.el.pid.options].some((o) => o.value === e.pid)) this.el.pid.append(h('option', { value: e.pid }, e.pid));
              this.el.pid.value = e.pid;
              this.sendFilters();
            },
          },
          'Filter by PID',
        ),
        h('button', { onclick: () => this.host.postMessage({ type: 'openInEditor', line: e.line }) }, 'Open in Editor'),
        h(
          'button',
          {
            'aria-label': 'Close details',
            onclick: () => {
              this.el.detail.hidden = true;
              this.selected = undefined;
              this.render();
            },
          },
          '×',
        ),
      ),
      h('div', { className: 'detail-grid' }, ...fields.flatMap(([k, v]) => [h('span', { className: 'muted', text: k }), h('span', { text: v })])),
      h('pre', { className: 'detail-message', text: e.message }),
    );
    this.el.detail.hidden = false;
  }

  // ---------------------------------------------------------------- columns, font, compact
  private togglePopup(popup: HTMLElement, render: () => void): void {
    const show = popup.hidden;
    for (const p of [this.el.columnsPanel, this.el.fontPanel, this.el.dialog]) p.hidden = true;
    if (show) {
      render();
      popup.hidden = false;
    }
  }

  setColumns(columns: LogColumn[]): void {
    this.columns = normalizeLogColumns(columns);
    this.host.postMessage({ type: 'saveColumns', columns: this.columns });
    this.renderHeader();
    this.render();
    if (!this.el.columnsPanel.hidden) this.renderColumnsPanel();
  }

  renderColumnsPanel(): void {
    const move = (i: number, d: number) => {
      const c = [...this.columns];
      const j = i + d;
      if (j < 0 || j >= c.length) return;
      [c[i], c[j]] = [c[j], c[i]];
      this.setColumns(c);
    };
    this.el.columnsPanel.replaceChildren(
      h(
        'ul',
        {},
        ...this.columns.map((c, i) =>
          h(
            'li',
            { 'data-col': c.id },
            h('input', {
              type: 'checkbox',
              checked: c.visible,
              'aria-label': `Show ${LOG_COLUMN_LABELS[c.id]}`,
              onchange: (e: Event) => this.setColumns(this.columns.map((x) => (x.id === c.id ? { ...x, visible: (e.target as HTMLInputElement).checked } : x))),
            }),
            h('span', { className: 'name', text: LOG_COLUMN_LABELS[c.id] }),
            h('button', { 'aria-label': `Move ${LOG_COLUMN_LABELS[c.id]} up`, onclick: () => move(i, -1) }, '↑'),
            h('button', { 'aria-label': `Move ${LOG_COLUMN_LABELS[c.id]} down`, onclick: () => move(i, 1) }, '↓'),
          ),
        ),
      ),
      h('div', { className: 'panel-actions' }, h('button', { onclick: () => this.host.postMessage({ type: 'resetColumns' }) }, 'Reset'), h('button', { onclick: () => (this.el.columnsPanel.hidden = true) }, 'Close')),
    );
  }

  private startResize(e: MouseEvent, id: LogColumn['id']): void {
    e.preventDefault();
    e.stopPropagation();
    const startX = e.clientX;
    const startW = this.columns.find((c) => c.id === id)?.width ?? 100;
    const move = (ev: MouseEvent) => {
      this.columns = this.columns.map((c) => (c.id === id ? { ...c, width: Math.max(30, Math.round(startW + ev.clientX - startX)) } : c));
      this.renderHeader();
      this.render();
    };
    const up = () => {
      document.removeEventListener('mousemove', move);
      document.removeEventListener('mouseup', up);
      this.setColumns(this.columns);
    };
    document.addEventListener('mousemove', move);
    document.addEventListener('mouseup', up);
  }

  applyView(view: LogViewOptions, save: boolean): void {
    // keep the same first row in view when the row height changes
    const first = Math.floor(this.el.scroll.scrollTop / this.rowHeight);
    this.view = normalizeLogViewOptions(view);
    this.root.style.setProperty('--log-row-h', `${this.rowHeight}px`);
    this.root.style.setProperty('--log-font-size', `${this.view.fontSize}px`);
    if (this.view.fontFamily) this.root.style.setProperty('--log-font', this.view.fontFamily);
    else this.root.style.removeProperty('--log-font');
    this.el.compact.setAttribute('aria-pressed', String(this.view.compact));
    this.render();
    this.el.scroll.scrollTop = first * this.rowHeight;
    if (save) this.host.postMessage({ type: 'saveView', view: this.view });
  }

  renderFontPanel(): void {
    const family = h('input', { id: 'fontFamily', value: this.view.fontFamily, placeholder: 'editor font', 'aria-label': 'Font family' });
    const size = h('input', { id: 'fontSize', type: 'number', min: MIN_LOG_FONT_SIZE, max: MAX_LOG_FONT_SIZE, value: this.view.fontSize, 'aria-label': 'Font size' });
    const apply = () => this.applyView({ ...this.view, fontFamily: family.value, fontSize: Number(size.value) || DEFAULT_LOG_FONT_SIZE }, true);
    family.addEventListener('change', apply);
    size.addEventListener('change', apply);
    this.el.fontPanel.replaceChildren(
      h('label', {}, 'Font ', family),
      h('label', {}, 'Size ', size),
      h('div', { className: 'panel-actions' }, h('button', { onclick: () => this.applyView({ ...this.view, fontFamily: '', fontSize: DEFAULT_LOG_FONT_SIZE }, true) }, 'Default'), h('button', { onclick: () => (this.el.fontPanel.hidden = true) }, 'Close')),
    );
  }

  // ---------------------------------------------------------------- highlight rules
  /** rules being edited in the dialog */
  draft: HighlightRule[] = [];

  openHighlights(): void {
    this.draft = this.rules.map((r) => ({ ...r }));
    this.togglePopup(this.el.dialog, () => this.renderHighlights());
  }

  renderHighlights(): void {
    const update = (i: number, patch: Partial<HighlightRule>) => {
      this.draft[i] = { ...this.draft[i], ...patch };
      this.renderHighlights();
    };
    const move = (i: number, d: number) => {
      const j = i + d;
      if (j < 0 || j >= this.draft.length) return;
      [this.draft[i], this.draft[j]] = [this.draft[j], this.draft[i]];
      this.renderHighlights();
    };
    const errors = this.draft.map((r) => (r.regex && r.text ? regexError(r.text) : undefined));
    const list = h(
      'div',
      { className: 'rules' },
      ...this.draft.map((r, i) => {
        const text = h('input', { className: `rule-text${errors[i] ? ' invalid' : ''}`, value: r.text, placeholder: 'text or regex', 'aria-label': 'Match', title: errors[i] ?? '' });
        // updated in place (no re-render): a click on Save right after typing must still reach the Save button
        text.addEventListener('input', () => {
          this.draft[i] = { ...this.draft[i], text: text.value };
          const err = this.draft[i].regex && text.value ? regexError(text.value) : undefined;
          text.classList.toggle('invalid', !!err);
          text.title = err ?? '';
          this.updateSaveState();
        });
        const color = h('input', { type: 'color', value: isValidHexColor(r.color) && r.color.length === 7 ? r.color : DEFAULT_HIGHLIGHT_COLOR, 'aria-label': 'Background colour' });
        color.addEventListener('change', () => update(i, { color: color.value }));
        const textColor = h('input', { type: 'color', value: r.textColor ?? contrastingTextColor(r.color), 'aria-label': 'Text colour', disabled: !r.textColor });
        textColor.addEventListener('change', () => update(i, { textColor: textColor.value }));
        const sample = h('span', { className: 'sample', text: 'Sample' });
        sample.style.background = r.color;
        sample.style.color = r.textColor ?? contrastingTextColor(r.color);
        return h(
          'div',
          { className: 'rule', 'data-rule': i },
          h('input', { type: 'checkbox', checked: r.enabled, 'aria-label': 'Enabled', onchange: (e: Event) => update(i, { enabled: (e.target as HTMLInputElement).checked }) }),
          text,
          h('label', { className: 'check' }, h('input', { type: 'checkbox', checked: !!r.regex, 'aria-label': 'Regex', onchange: (e: Event) => update(i, { regex: (e.target as HTMLInputElement).checked }) }), ' Regex'),
          h(
            'select',
            { 'aria-label': 'Highlight', onchange: (e: Event) => update(i, { mode: (e.target as HTMLSelectElement).value === 'line' ? 'line' : 'text' }) },
            h('option', { value: 'text', selected: r.mode === 'text' }, 'Matched text'),
            h('option', { value: 'line', selected: r.mode === 'line' }, 'Whole line'),
          ),
          color,
          h(
            'span',
            { className: 'presets' },
            ...HIGHLIGHT_PRESET_COLORS.map((p) => {
              const b = h('button', { className: 'swatch', 'aria-label': `Colour ${p}`, title: p, onclick: () => update(i, { color: p }) });
              b.style.background = p;
              return b;
            }),
          ),
          h(
            'label',
            { className: 'check', title: 'Own text colour (otherwise black or white, whichever is more readable)' },
            h('input', {
              type: 'checkbox',
              checked: !!r.textColor,
              'aria-label': 'Own text colour',
              onchange: (e: Event) => update(i, { textColor: (e.target as HTMLInputElement).checked ? contrastingTextColor(r.color) : undefined }),
            }),
            ' Text',
          ),
          textColor,
          sample,
          h('button', { 'aria-label': 'Higher priority', onclick: () => move(i, -1) }, '↑'),
          h('button', { 'aria-label': 'Lower priority', onclick: () => move(i, 1) }, '↓'),
          h(
            'button',
            {
              'aria-label': 'Delete rule',
              onclick: () => {
                this.draft.splice(i, 1);
                this.renderHighlights();
              },
            },
            '🗑',
          ),
        );
      }),
    );
    const invalid = errors.some(Boolean);
    this.el.dialog.replaceChildren(
      h('h3', { text: 'Highlights' }),
      h('p', { className: 'muted', text: 'Rules apply in order: the first matching rule wins. Matching ignores case.' }),
      list,
      h(
        'div',
        { className: 'panel-actions' },
        h(
          'button',
          {
            id: 'addRule',
            onclick: () => {
              this.draft.push({ id: `h${Date.now().toString(36)}${this.draft.length}`, text: '', color: DEFAULT_HIGHLIGHT_COLOR, mode: 'text', enabled: true });
              this.renderHighlights();
            },
          },
          'Add rule',
        ),
        h('span', { className: 'grow' }),
        h('button', { id: 'saveRules', className: 'primary', disabled: invalid, title: invalid ? 'Fix the invalid regular expressions first' : '', onclick: () => this.saveHighlights() }, 'Save'),
        h('button', { onclick: () => (this.el.dialog.hidden = true) }, 'Cancel'),
      ),
    );
  }

  private updateSaveState(): void {
    const invalid = this.draft.some((r) => r.regex && r.text && regexError(r.text));
    const save = this.el.dialog.querySelector<HTMLButtonElement>('#saveRules');
    if (save) {
      save.disabled = !!invalid;
      save.title = invalid ? 'Fix the invalid regular expressions first' : '';
    }
  }

  saveHighlights(): void {
    this.host.postMessage({ type: 'saveRules', rules: this.draft.filter((r) => r.text.trim()) });
    this.el.dialog.hidden = true;
  }
}
