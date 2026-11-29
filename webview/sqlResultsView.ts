import type { FromSql, SqlConnectionState, SqlStatementOutcome, ToSql } from '../src/sql/messages';
import type { SqlValue } from '../src/sql/sqlEngine';
import { h } from './tableView';

export interface SqlHost {
  postMessage(msg: FromSql): void;
}

/** "SELECT \"Name\" FROM PUB.\"Customer\" WHERE …" → first line, shortened */
export function shortStatement(sql: string, max = 60): string {
  const one = sql
    .replace(/--[^\n]*\n?/g, ' ')
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return one.length > max ? one.slice(0, max - 1) + '…' : one;
}

/** Sort comparison: unknown values last, numbers as numbers */
export function compareValues(a: SqlValue, b: SqlValue, numeric: boolean): number {
  if (a === null || a === undefined) return b === null || b === undefined ? 0 : 1;
  if (b === null || b === undefined) return -1;
  if (numeric) return Number(a) - Number(b);
  return String(a).localeCompare(String(b));
}

function rowCount(n: number): string {
  return `${n} row${n === 1 ? '' : 's'}`;
}

/** Results of SQL statements: one tab per statement, a Messages tab, transaction controls. */
export class SqlResultsView {
  outcomes: SqlStatementOutcome[] = [];
  tab: number | 'messages' = 'messages';
  running = false;
  connection?: SqlConnectionState;
  private batch = 0;
  private expected = 0;
  private cancelled = false;
  private sort: { index: number; column: number; desc: boolean } | undefined;
  private title = '';
  private header!: HTMLElement;
  private tabs!: HTMLElement;
  private content!: HTMLElement;

  constructor(
    private readonly root: HTMLElement,
    private readonly host: SqlHost,
  ) {
    this.renderFrame();
  }

  receive(msg: ToSql): void {
    switch (msg.type) {
      case 'init':
        this.title = msg.title;
        this.renderFrame();
        this.render();
        break;
      case 'batch':
        this.batch = msg.batch;
        this.expected = msg.count;
        this.outcomes = [];
        this.sort = undefined;
        this.running = true;
        this.cancelled = false;
        this.connection = msg.connection;
        this.tab = 'messages';
        this.render();
        break;
      case 'outcome':
        if (msg.batch !== this.batch) return;
        this.outcomes.push(msg.outcome);
        // show the first result as soon as it is there, an error at once
        if (this.tab === 'messages' && (msg.outcome.result?.kind === 'rows' || msg.outcome.error)) this.tab = msg.outcome.error ? 'messages' : msg.outcome.index;
        this.render();
        break;
      case 'rows': {
        if (msg.batch !== this.batch) return;
        const r = this.outcomes.find((o) => o.index === msg.index)?.result;
        if (r?.kind === 'rows') {
          r.rows.push(...msg.rows);
          r.more = msg.more;
        }
        this.render();
        break;
      }
      case 'done':
        if (msg.batch !== this.batch) return;
        this.running = false;
        this.cancelled = msg.cancelled;
        this.render();
        break;
      case 'connection':
        this.connection = msg.connection;
        this.render();
        break;
      case 'error':
        this.header.querySelector('.status')!.textContent = `⚠ ${msg.message}`;
        break;
    }
  }

  private renderFrame(): void {
    this.header = h('div', { id: 'toolbar' });
    this.tabs = h('div', { className: 'tabs', role: 'tablist' });
    this.content = h('div', { id: 'content', className: 'sql-content' });
    this.root.replaceChildren(this.header, this.tabs, this.content);
  }

  private renderHeader(): void {
    const c = this.connection;
    const auto = h('input', {
      type: 'checkbox',
      id: 'autocommit',
      checked: c?.autoCommit ?? true,
      disabled: !c || this.running,
      onchange: (e: Event) => this.host.postMessage({ type: 'autoCommit', value: (e.target as HTMLInputElement).checked }),
    });
    const done = this.outcomes.length;
    const status = this.running
      ? `running ${Math.min(done + 1, this.expected)} of ${this.expected}…`
      : this.cancelled
        ? 'cancelled'
        : done
          ? `${done} statement${done === 1 ? '' : 's'} run · ${this.outcomes.reduce((s, o) => s + (o.result?.durationMs ?? 0), 0)} ms`
          : '';
    this.header.replaceChildren(
      h('strong', { text: this.title }),
      c ? h('span', { className: 'conn', title: c.url, text: `${c.user} · ${c.url.replace(/^jdbc:datadirect:openedge:\/\//, '')}` }) : '',
      c?.readOnly ? h('span', { className: 'badge', text: 'read-only' }) : '',
      h('span', { className: 'status', 'aria-live': 'polite', text: status }),
      h('span', { className: 'spacer' }),
      h('label', { className: 'check', title: 'Commit every statement at once' }, auto, ' Auto-commit'),
      c?.inTransaction ? h('span', { className: 'badge warn', title: 'Changes not committed yet', text: '● transaction open' }) : '',
      h('button', { id: 'commit', disabled: !c?.inTransaction || this.running, onclick: () => this.host.postMessage({ type: 'commit' }) }, 'Commit'),
      h('button', { id: 'rollback', disabled: !c?.inTransaction || this.running, onclick: () => this.host.postMessage({ type: 'rollback' }) }, 'Rollback'),
      h('button', { id: 'cancel', hidden: !this.running, onclick: () => this.host.postMessage({ type: 'cancel' }) }, '■ Cancel'),
    );
  }

  private tabLabel(o: SqlStatementOutcome): string {
    if (o.error) return `${o.index + 1} · error`;
    const r = o.result!;
    if (o.statement.startsWith('-- plan of:')) return `${o.index + 1} · plan`;
    return r.kind === 'rows' ? `${o.index + 1} · ${rowCount(r.rows.length)}${r.more ? '+' : ''}` : `${o.index + 1} · ${r.count} affected`;
  }

  render(): void {
    this.renderHeader();
    const tab = (id: number | 'messages', label: string, cls?: string) =>
      h(
        'button',
        {
          role: 'tab',
          'data-tab': String(id),
          className: [id === this.tab ? 'active' : '', cls ?? ''].filter(Boolean).join(' ') || undefined,
          'aria-selected': id === this.tab ? 'true' : 'false',
          onclick: () => {
            this.tab = id;
            this.render();
          },
        },
        label,
      );
    this.tabs.replaceChildren(
      ...this.outcomes.filter((o) => o.result?.kind === 'rows' || o.error).map((o) => tab(o.index, this.tabLabel(o), o.error ? 'error' : undefined)),
      tab('messages', 'Messages'),
    );
    const o = this.tab === 'messages' ? undefined : this.outcomes.find((x) => x.index === this.tab);
    if (o?.result?.kind === 'rows') this.renderRows(o);
    else this.renderMessages();
  }

  private renderMessages(): void {
    if (!this.outcomes.length) {
      this.content.replaceChildren(h('div', { className: 'note', text: this.running ? 'Running…' : 'Run a statement: Ctrl+Enter in a .sql editor (the statement under the cursor, or the selection).' }));
      return;
    }
    const list = h('div', { className: 'messages' });
    for (const o of this.outcomes) {
      const r = o.result;
      const what = o.error ? o.error.message : r?.kind === 'rows' ? `${rowCount(r.rows.length)}${r.more ? ' (more available)' : ''}` : `${r!.count} row${r!.count === 1 ? '' : 's'} affected`;
      const item = h(
        'div',
        { className: 'message' + (o.error ? ' error' : ''), 'data-index': o.index },
        h('div', { className: 'stmt' }, h('b', { text: `${o.index + 1}. ` }), h('code', { text: shortStatement(o.statement, 200) })),
        h('div', { className: 'what', text: `${o.error ? '✖ ' : '✔ '}${what}${r ? ` · ${r.durationMs} ms` : ''}${o.error?.sqlState ? ` · SQLSTATE ${o.error.sqlState}` : ''}` }),
      );
      if (o.error?.hint) item.append(h('div', { className: 'hint', text: o.error.hint }));
      for (const w of r?.warnings ?? []) item.append(h('div', { className: 'hint', text: `⚠ ${w}` }));
      list.append(item);
    }
    if (!this.running && this.outcomes.length < this.expected) {
      list.append(h('div', { className: 'note', text: `${this.expected - this.outcomes.length} statement(s) not run${this.cancelled ? ' (cancelled)' : ' after the error'}.` }));
    }
    this.content.replaceChildren(list);
  }

  private renderRows(o: SqlStatementOutcome): void {
    const r = o.result!;
    if (r.kind !== 'rows') return;
    const order = r.rows.map((_, i) => i);
    const s = this.sort?.index === o.index ? this.sort : undefined;
    if (s) {
      const numeric = r.columns[s.column].numeric;
      const unknown = (v: SqlValue) => v === null || v === undefined;
      order.sort((a, b) => {
        const va = r.rows[a][s.column];
        const vb = r.rows[b][s.column];
        // unknown values last in both directions
        if (unknown(va) || unknown(vb)) return compareValues(va, vb, numeric) || a - b;
        return compareValues(va, vb, numeric) * (s.desc ? -1 : 1) || a - b;
      });
    }
    const head = h(
      'tr',
      {},
      h('th', { className: 'rownum', text: '#' }),
      ...r.columns.map((c, i) =>
        h(
          'th',
          {
            title: `${c.name} · ${c.type}${c.precision ? `(${c.precision}${c.scale ? `,${c.scale}` : ''})` : ''} — click to sort`,
            'data-col': i,
            className: c.numeric ? 'num' : undefined,
            onclick: () => {
              this.sort = s?.column === i ? (s.desc ? undefined : { index: o.index, column: i, desc: true }) : { index: o.index, column: i, desc: false };
              this.render();
            },
          },
          c.label || c.name,
          s?.column === i ? (s.desc ? ' ▼' : ' ▲') : '',
        ),
      ),
    );
    const body = h('tbody', {});
    for (const i of order) {
      body.append(
        h(
          'tr',
          {},
          h('td', { className: 'rownum', text: String(i + 1) }),
          ...r.rows[i].map((v, k) => h('td', { className: [r.columns[k].numeric ? 'num' : '', v === null ? 'null' : ''].filter(Boolean).join(' ') || undefined, text: v === null ? '?' : String(v) })),
        ),
      );
    }
    const actions = h(
      'div',
      { className: 'result-actions' },
      h('span', { className: 'count', text: `${rowCount(r.rows.length)}${r.more ? ' read, more available' : ''} · ${r.durationMs} ms` }),
      r.more ? h('button', { id: 'more', disabled: this.running, onclick: () => this.host.postMessage({ type: 'fetchMore', index: o.index }) }, 'Fetch more') : '',
      h('span', { className: 'spacer' }),
      h('button', { id: 'copy', title: 'Copy the rows (tab-separated, for a spreadsheet)', onclick: () => this.host.postMessage({ type: 'copy', index: o.index }) }, 'Copy'),
      ...(['csv', 'json', 'xlsx'] as const).map((f) => h('button', { 'data-export': f, onclick: () => this.host.postMessage({ type: 'export', index: o.index, format: f }) }, f.toUpperCase())),
    );
    const table = h('table', { className: 'vst sql-grid' }, h('thead', {}, head), body);
    this.content.replaceChildren(actions, h('div', { className: 'sql-scroll' }, table), h('div', { className: 'stmt-footer', title: o.statement, text: shortStatement(o.statement, 300) }));
  }
}
