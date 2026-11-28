/** Database analysis report (webview): sortable, filterable record block summary and the raw report */
import { DbanalysRow, HIGH_FACTOR } from '../src/dbadmin/dbanalys';
import type { FromDbanalys, ToDbanalys } from '../src/dbadmin/dbanalysPanel';
import { h } from './tableView';

export interface DbanalysHost {
  postMessage(msg: FromDbanalys): void;
}

type Key = keyof DbanalysRow;

const COLUMNS: { key: Key; label: string; numeric: boolean; title?: string }[] = [
  { key: 'table', label: 'Table', numeric: false },
  { key: 'area', label: 'Area', numeric: false },
  { key: 'records', label: 'Records', numeric: true },
  { key: 'sizeBytes', label: 'Size', numeric: true },
  { key: 'meanRecord', label: 'Mean record (B)', numeric: true },
  { key: 'maxRecord', label: 'Max record (B)', numeric: true },
  { key: 'fragments', label: 'Fragments', numeric: true },
  { key: 'fragmentFactor', label: 'Fragment factor', numeric: true, title: `Above ${HIGH_FACTOR}: records split over several blocks` },
  { key: 'scatterFactor', label: 'Scatter factor', numeric: true, title: `Above ${HIGH_FACTOR}: records spread over many blocks (consider a dump / load)` },
];

export class DbanalysView {
  report?: ToDbanalys;
  sortKey: Key = 'sizeBytes';
  descending = true;
  private readonly title = h('h2');
  private readonly summary = h('div', { className: 'muted' });
  private readonly filter: HTMLInputElement;
  private readonly body = h('tbody');
  private readonly head = h('tr');
  private readonly empty = h('div', { className: 'muted', hidden: true, text: 'No record block summary was found in the report: see the raw report below.' });
  private readonly raw = h('pre', { className: 'raw' });

  constructor(
    root: HTMLElement,
    private readonly host: DbanalysHost,
  ) {
    this.filter = h('input', { id: 'dbaFilter', type: 'search', placeholder: 'Filter tables or areas', 'aria-label': 'Filter tables or areas', oninput: () => this.render() });
    const rerun = h('button', { id: 'rerun', title: 'Run proutil -C dbanalys again', onclick: () => this.host.postMessage({ type: 'rerun' }) }, 'Analyze again');
    root.replaceChildren(
      h('div', { id: 'toolbar' }, this.title, h('span', { className: 'grow' }), rerun),
      h('div', { className: 'dba-body' }, this.summary, this.filter, h('div', { className: 'dba-table' }, h('table', { id: 'dbaTable' }, h('thead', {}, this.head), this.body)), this.empty, h('details', {}, h('summary', { text: 'Raw dbanalys report' }), this.raw)),
    );
  }

  receive(msg: ToDbanalys): void {
    if (msg.type !== 'report') return;
    this.report = msg;
    this.title.textContent = `dbanalys · ${msg.db}`;
    this.title.title = msg.dbPath;
    const records = msg.rows.reduce((n, r) => n + r.records, 0);
    const high = msg.rows.filter((r) => r.fragmentFactor > HIGH_FACTOR || r.scatterFactor > HIGH_FACTOR).length;
    this.summary.textContent = `${msg.rows.length} tables · ${records.toLocaleString()} records · ${high} with a factor above ${HIGH_FACTOR} · ${msg.time}`;
    this.raw.textContent = msg.raw;
    this.empty.hidden = msg.rows.length > 0;
    this.render();
  }

  sortBy(key: Key): void {
    this.descending = key === this.sortKey ? !this.descending : COLUMNS.find((c) => c.key === key)!.numeric;
    this.sortKey = key;
    this.render();
  }

  render(): void {
    this.head.replaceChildren(
      ...COLUMNS.map((c) =>
        h(
          'th',
          {
            'data-key': c.key,
            className: c.numeric ? 'num' : undefined,
            title: c.title ?? 'Click to sort',
            'aria-sort': c.key === this.sortKey ? (this.descending ? 'descending' : 'ascending') : undefined,
            onclick: () => this.sortBy(c.key),
          },
          c.label + (c.key === this.sortKey ? (this.descending ? ' ▼' : ' ▲') : ''),
        ),
      ),
    );
    const f = this.filter.value.trim().toLowerCase();
    const numeric = COLUMNS.find((c) => c.key === this.sortKey)!.numeric;
    const rows = (this.report?.rows ?? [])
      .filter((r) => !f || r.table.toLowerCase().includes(f) || r.area.toLowerCase().includes(f))
      .sort((a, b) => {
        const x = a[this.sortKey];
        const y = b[this.sortKey];
        const d = numeric ? Number(x) - Number(y) : String(x).localeCompare(String(y));
        return this.descending ? -d : d;
      });
    this.body.replaceChildren(
      ...rows.map((r) =>
        h(
          'tr',
          { 'data-table': r.table },
          h('td', { text: r.table }),
          h('td', { text: r.area }),
          h('td', { className: 'num', text: r.records.toLocaleString() }),
          h('td', { className: 'num', text: r.size }),
          h('td', { className: 'num', text: String(r.meanRecord) }),
          h('td', { className: 'num', text: String(r.maxRecord) }),
          h('td', { className: 'num', text: r.fragments.toLocaleString() }),
          h('td', { className: `num${r.fragmentFactor > HIGH_FACTOR ? ' high' : ''}`, text: r.fragmentFactor.toFixed(1) }),
          h('td', { className: `num${r.scatterFactor > HIGH_FACTOR ? ' high' : ''}`, text: r.scatterFactor.toFixed(1) }),
        ),
      ),
    );
  }
}
