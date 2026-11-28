/**
 * Small SVG time-series chart for the database monitor: themed with the VS Code chart colours, gaps for unknown
 * values, optional threshold line, hover line with the values. No third-party code (works offline / in containers).
 */
export interface ChartPoint {
  t: number;
  v: number | null;
}

export interface ChartSeries {
  label: string;
  /** CSS colour, e.g. var(--vscode-charts-blue) */
  color: string;
  points: ChartPoint[];
}

export interface ChartOptions {
  from: number;
  to: number;
  /** fixed 0..100 scale */
  percent?: boolean;
  unit?: string;
  threshold?: { value: number; label: string };
  width?: number;
  height?: number;
}

export const SERIES_COLORS = ['var(--vscode-charts-blue)', 'var(--vscode-charts-orange)', 'var(--vscode-charts-green)', 'var(--vscode-charts-purple)', 'var(--vscode-charts-red)', 'var(--vscode-charts-yellow)'];

const NS = 'http://www.w3.org/2000/svg';
const PAD = { left: 44, right: 8, top: 8, bottom: 20 };

function el<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number>): SVGElementTagNameMap[K] {
  const e = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v));
  return e;
}

/** 1, 2, 5 × 10^n just above the value */
export function niceMax(v: number): number {
  if (!(v > 0)) return 1;
  const p = 10 ** Math.floor(Math.log10(v));
  for (const m of [1, 2, 2.5, 5, 10]) if (v <= m * p) return m * p;
  return 10 * p;
}

export function formatValue(v: number): string {
  if (Math.abs(v) >= 1e6) return `${Math.round(v / 1e5) / 10}M`;
  if (Math.abs(v) >= 1e4) return `${Math.round(v / 100) / 10}k`;
  return Number.isInteger(v) ? String(v) : v.toFixed(v < 10 ? 2 : 1);
}

function clock(t: number): string {
  const d = new Date(t);
  return [d.getHours(), d.getMinutes(), d.getSeconds()].map((n) => String(n).padStart(2, '0')).join(':');
}

/** SVG path of a series, broken where values are unknown */
export function seriesPath(points: ChartPoint[], x: (t: number) => number, y: (v: number) => number): string {
  let d = '';
  let pen = false;
  for (const p of points) {
    if (p.v === null || !Number.isFinite(p.v)) {
      pen = false;
      continue;
    }
    d += `${pen ? 'L' : 'M'}${x(p.t).toFixed(1)},${y(p.v).toFixed(1)}`;
    pen = true;
  }
  return d;
}

export function renderChart(series: ChartSeries[], o: ChartOptions): SVGSVGElement {
  const W = o.width ?? 480;
  const H = o.height ?? 160;
  const iw = W - PAD.left - PAD.right;
  const ih = H - PAD.top - PAD.bottom;
  const span = Math.max(1, o.to - o.from);
  const all = series.flatMap((s) => s.points.map((p) => p.v)).filter((v): v is number => v !== null && Number.isFinite(v));
  const max = o.percent ? 100 : niceMax(Math.max(...all, o.threshold?.value ?? 0, 0));
  const x = (t: number) => PAD.left + ((t - o.from) / span) * iw;
  const y = (v: number) => PAD.top + ih - (Math.min(v, max) / max) * ih;

  const svg = el('svg', { viewBox: `0 0 ${W} ${H}`, class: 'chart', role: 'img', preserveAspectRatio: 'none' });
  svg.setAttribute('aria-label', series.map((s) => s.label).join(', '));
  for (const f of [0, 0.5, 1]) {
    const yy = PAD.top + ih - f * ih;
    svg.append(el('line', { x1: PAD.left, x2: W - PAD.right, y1: yy, y2: yy, class: 'grid' }));
    const label = el('text', { x: PAD.left - 4, y: yy + 3, class: 'axis', 'text-anchor': 'end' });
    label.textContent = formatValue(max * f) + (o.unit === '%' && f === 1 ? '%' : '');
    svg.append(label);
  }
  for (const [t, anchor] of [
    [o.from, 'start'],
    [o.to, 'end'],
  ] as const) {
    const label = el('text', { x: x(t), y: H - 4, class: 'axis', 'text-anchor': anchor });
    label.textContent = clock(t);
    svg.append(label);
  }
  if (o.threshold) {
    const yy = y(o.threshold.value);
    svg.append(el('line', { x1: PAD.left, x2: W - PAD.right, y1: yy, y2: yy, class: 'threshold' }));
    const label = el('text', { x: W - PAD.right - 2, y: yy - 3, class: 'threshold-label', 'text-anchor': 'end' });
    label.textContent = o.threshold.label;
    svg.append(label);
  }
  series.forEach((s, i) => {
    const d = seriesPath(s.points, x, y);
    if (!d) return;
    const path = el('path', { d, class: 'series', 'data-series': i });
    path.style.stroke = s.color;
    svg.append(path);
  });

  // hover: vertical line + values of the nearest point
  const hover = el('g', { class: 'hover', visibility: 'hidden' });
  const vline = el('line', { y1: PAD.top, y2: PAD.top + ih, class: 'hover-line' });
  const tip = el('text', { class: 'hover-text', y: PAD.top + 10 });
  hover.append(vline, tip);
  svg.append(hover);
  const overlay = el('rect', { x: PAD.left, y: PAD.top, width: iw, height: ih, fill: 'transparent' });
  overlay.addEventListener('mousemove', (e) => {
    const rect = svg.getBoundingClientRect();
    const sx = rect.width ? ((e.clientX - rect.left) / rect.width) * W : PAD.left;
    const t = o.from + ((sx - PAD.left) / iw) * span;
    showHover(t);
  });
  overlay.addEventListener('mouseleave', () => hover.setAttribute('visibility', 'hidden'));
  svg.append(overlay);

  function showHover(t: number): void {
    const times = series.flatMap((s) => s.points.map((p) => p.t));
    if (!times.length) return;
    const nearest = times.reduce((a, b) => (Math.abs(b - t) < Math.abs(a - t) ? b : a));
    const xx = x(nearest);
    vline.setAttribute('x1', String(xx));
    vline.setAttribute('x2', String(xx));
    tip.setAttribute('x', String(xx > PAD.left + iw / 2 ? xx - 6 : xx + 6));
    tip.setAttribute('text-anchor', xx > PAD.left + iw / 2 ? 'end' : 'start');
    tip.textContent =
      clock(nearest) +
      '  ' +
      series
        .map((s) => {
          const p = s.points.find((q) => q.t === nearest);
          return `${s.label} ${p && p.v !== null ? formatValue(p.v) + (o.unit ?? '') : '–'}`;
        })
        .join('  ');
    hover.setAttribute('visibility', 'visible');
  }
  (svg as unknown as { showHover: (t: number) => void }).showHover = showHover;
  return svg;
}
