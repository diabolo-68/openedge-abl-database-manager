/**
 * Horizontal bar chart of the database monitor (table activity): one row per item, highest at the top, the value at
 * the end of the bar and the exact value on hover. Plain HTML and CSS (crisp text at any width), themed with the
 * VS Code chart colours. No third-party code.
 */
import { formatValue } from './chart';
import { h } from './tableView';

export interface Bar {
  label: string;
  value: number;
}

export interface BarChartOptions {
  /** CSS colour, e.g. var(--vscode-charts-blue) */
  color: string;
  /** accessible name of the chart */
  label: string;
  /** shown when there is no bar */
  empty?: string;
  /** a bar was clicked (keyboard: Enter / Space) */
  onSelect?: (label: string) => void;
}

/** Width of a bar in % of the largest one; a value above 0 always gets a visible bar */
export function barWidth(value: number, max: number): number {
  if (!(max > 0) || !(value > 0)) return 0;
  return Math.max(0.5, Math.round((value / max) * 1000) / 10);
}

export function renderBarChart(bars: readonly Bar[], o: BarChartOptions): HTMLElement {
  const list = h('div', { className: 'bars', role: 'list', 'aria-label': o.label });
  if (!bars.length) {
    list.append(h('div', { className: 'note', text: o.empty ?? 'No activity' }));
    return list;
  }
  const max = Math.max(...bars.map((b) => b.value));
  for (const b of bars) {
    const exact = b.value.toLocaleString('en-US');
    const fill = h('span', { className: 'bar-fill' });
    fill.style.width = `${barWidth(b.value, max)}%`;
    fill.style.background = o.color;
    const row = h(
      'div',
      {
        className: 'bar-row' + (o.onSelect ? ' clickable' : ''),
        role: 'listitem',
        'data-label': b.label,
        title: `${b.label}: ${exact}${o.onSelect ? ' — click to open the table' : ''}`,
        'aria-label': `${b.label}: ${exact}`,
        tabindex: o.onSelect ? 0 : undefined,
      },
      h('span', { className: 'bar-label', text: b.label }),
      h('span', { className: 'bar-track' }, fill),
      h('span', { className: 'bar-value', text: formatValue(b.value) }),
    );
    if (o.onSelect) {
      const select = o.onSelect;
      row.addEventListener('click', () => select(b.label));
      row.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          select(b.label);
        }
      });
    }
    list.append(row);
  }
  return list;
}
