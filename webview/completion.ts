/** Completion in the query editor: field names of the table, then ABL keywords and operators. Pure (unit-tested). */

export type CompletionKind = 'field' | 'keyword' | 'operator';

export interface CompletionItem {
  label: string;
  kind: CompletionKind;
  detail?: string;
}

export interface CompletionContext {
  /** the word before the caret */
  prefix: string;
  /** where the word starts (replaced on accept) */
  start: number;
}

export const ABL_KEYWORDS = [
  'and', 'or', 'not', 'begins', 'matches', 'contains', 'eq', 'ne', 'lt', 'le', 'gt', 'ge',
  'by', 'descending', 'use-index', 'true', 'false', 'yes', 'no', 'today', 'now',
  'lookup', 'can-do', 'index', 'substring', 'string', 'integer', 'decimal', 'date', 'length', 'trim',
  'upper', 'lower', 'month', 'year', 'day', 'weekday', 'entry', 'num-entries',
];

export const ABL_OPERATORS = ['=', '<>', '<', '<=', '>', '>=', '?'];

const WORD = /[A-Za-z0-9_\-#$%&]*$/;

/** The word being typed, or undefined inside a string literal */
export function completionContext(text: string, caret: number): CompletionContext | undefined {
  const before = text.slice(0, caret);
  let quote: string | undefined;
  for (const ch of before) {
    if (quote) {
      if (ch === quote) quote = undefined;
    } else if (ch === '"' || ch === "'") quote = ch;
  }
  if (quote) return undefined;
  const prefix = WORD.exec(before)?.[0] ?? '';
  return { prefix, start: caret - prefix.length };
}

const rank = (label: string, p: string): number => {
  const l = label.toLowerCase();
  if (!p) return 1;
  if (l.startsWith(p)) return 0;
  return l.includes(p) ? 1 : -1;
};

/** Items for a prefix: fields first (names beginning with the prefix before the ones containing it), then keywords, then operators */
export function completions(prefix: string, fields: { name: string; type?: string }[], max = 50): CompletionItem[] {
  const p = prefix.toLowerCase();
  const pick = (items: CompletionItem[]) =>
    items
      .map((it) => ({ it, r: rank(it.label, p) }))
      .filter((x) => x.r >= 0 && x.it.label.toLowerCase() !== p)
      .sort((a, b) => a.r - b.r)
      .map((x) => x.it);
  const fieldItems = pick(fields.map((f) => ({ label: f.name, kind: 'field' as const, detail: f.type })));
  // keywords only by prefix: "an" → and, not every word containing "an"
  const keywordItems = ABL_KEYWORDS.filter((k) => (p ? k.startsWith(p) && k !== p : true)).map((k) => ({ label: k, kind: 'keyword' as const }));
  const operatorItems = p ? [] : ABL_OPERATORS.map((o) => ({ label: o, kind: 'operator' as const }));
  return [...fieldItems, ...keywordItems, ...operatorItems].slice(0, max);
}

/** Replaces the word at the caret with the item; returns the new text and caret */
export function applyCompletion(text: string, ctx: CompletionContext, caret: number, label: string): { text: string; caret: number } {
  const after = text.slice(caret);
  const space = /^\s/.test(after) ? '' : ' ';
  const inserted = label + space;
  return { text: text.slice(0, ctx.start) + inserted + after, caret: ctx.start + inserted.length };
}

