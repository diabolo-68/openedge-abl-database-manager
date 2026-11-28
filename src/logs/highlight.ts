/**
 * Highlight rules of the log viewer: validation and matching. Pure (unit tested; bundled in the webview).
 * Ported from the OpenEdge ABL - Project Manager (same author, MIT).
 */
import type { LogEntry } from './logParser';
import { regexError } from './logParser';

export const DEFAULT_HIGHLIGHT_COLOR = '#cca700';

export const HIGHLIGHT_PRESET_COLORS = ['#f14c4c', '#f0883e', '#cca700', '#e5e510', '#9ccc65', '#89d185', '#4ec9b0', '#29b8db', '#3794ff', '#a978e8', '#e06caa', '#9da5b4'] as const;

export interface HighlightRule {
  readonly id: string;
  /** text or regex to match (case-insensitive) */
  readonly text: string;
  /** background colour (#rgb / #rrggbb) */
  readonly color: string;
  /** text colour; the most readable one on the background when absent */
  readonly textColor?: string;
  /** whole line, or only the matched text of the message */
  readonly mode: 'line' | 'text';
  readonly enabled: boolean;
  readonly regex?: boolean;
}

export function isValidHexColor(color: unknown): color is string {
  return typeof color === 'string' && /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.test(color);
}

function fullHex(color: string): string {
  return color.length === 4 ? `#${color[1]}${color[1]}${color[2]}${color[2]}${color[3]}${color[3]}` : color;
}

function luminance(color: string): number {
  const hex = fullHex(color);
  const [r, g, b] = [hex.slice(1, 3), hex.slice(3, 5), hex.slice(5, 7)].map((c) => {
    const v = Number.parseInt(c, 16) / 255;
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** Black or white, whichever contrasts more with the background */
export function contrastingTextColor(background: string): '#000000' | '#ffffff' {
  if (!isValidHexColor(background)) return '#000000';
  const l = luminance(background);
  return (l + 0.05) / 0.05 >= 1.05 / (l + 0.05) ? '#000000' : '#ffffff';
}

export function ruleTextColor(rule: HighlightRule): string {
  return isValidHexColor(rule.textColor) ? rule.textColor : contrastingTextColor(rule.color);
}

/** Keeps valid rules only (stored state and webview messages are untrusted) */
export function sanitizeHighlightRules(rules: unknown): HighlightRule[] {
  if (!Array.isArray(rules)) return [];
  const out: HighlightRule[] = [];
  for (const raw of rules) {
    if (!raw || typeof raw !== 'object') continue;
    const c = raw as Partial<HighlightRule>;
    const text = typeof c.text === 'string' ? c.text.trim() : '';
    if (!text) continue;
    const regex = c.regex === true;
    if (regex && regexError(text) !== undefined) continue;
    out.push({
      id: typeof c.id === 'string' && c.id ? c.id.slice(0, 40) : `h${out.length}`,
      text,
      color: isValidHexColor(c.color) ? c.color : DEFAULT_HIGHLIGHT_COLOR,
      ...(isValidHexColor(c.textColor) ? { textColor: c.textColor } : {}),
      mode: c.mode === 'line' ? 'line' : 'text',
      enabled: c.enabled !== false,
      ...(regex ? { regex: true } : {}),
    });
  }
  return out;
}

/** Compiles rules once (rules apply in order: the first one wins) */
export class Highlighter {
  private readonly active: { rule: HighlightRule; re?: RegExp; lower: string; textColor: string }[];

  constructor(rules: readonly HighlightRule[]) {
    this.active = sanitizeHighlightRules(rules)
      .filter((r) => r.enabled)
      .map((rule) => ({ rule, re: rule.regex ? new RegExp(rule.text, 'gi') : undefined, lower: rule.text.toLowerCase(), textColor: ruleTextColor(rule) }));
  }

  get size(): number {
    return this.active.length;
  }

  private static searchable(e: LogEntry): string {
    return [e.timestamp, e.pid, e.tid, e.severity, e.process, e.messageNumber ? `(${e.messageNumber})` : '', e.message].join(' ');
  }

  /** Colours of the first line rule that matches the entry */
  line(e: LogEntry): { color: string; textColor: string } | undefined {
    const hay = Highlighter.searchable(e);
    const lower = hay.toLowerCase();
    for (const a of this.active) {
      if (a.rule.mode !== 'line') continue;
      const hit = a.re ? ((a.re.lastIndex = 0), a.re.test(hay)) : lower.includes(a.lower);
      if (hit) return { color: a.rule.color, textColor: a.textColor };
    }
    return undefined;
  }

  /** Non-overlapping ranges of the text rules in a message, sorted (earlier rules win overlaps) */
  ranges(text: string): { start: number; end: number; color: string; textColor: string }[] {
    const out: { start: number; end: number; color: string; textColor: string }[] = [];
    if (!text) return out;
    const lower = text.toLowerCase();
    for (const a of this.active) {
      if (a.rule.mode !== 'text') continue;
      const found: [number, number][] = [];
      if (a.re) {
        a.re.lastIndex = 0;
        let m: RegExpExecArray | null;
        while ((m = a.re.exec(text)) !== null) {
          if (m[0].length === 0) {
            a.re.lastIndex++;
            continue;
          }
          found.push([m.index, m.index + m[0].length]);
        }
      } else {
        for (let i = lower.indexOf(a.lower); i !== -1; i = lower.indexOf(a.lower, i + a.lower.length)) found.push([i, i + a.lower.length]);
      }
      for (const [start, end] of found) {
        if (!out.some((r) => start < r.end && end > r.start)) out.push({ start, end, color: a.rule.color, textColor: a.textColor });
      }
    }
    return out.sort((x, y) => x.start - y.start);
  }
}
