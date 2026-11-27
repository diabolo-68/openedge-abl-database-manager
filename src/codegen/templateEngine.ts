/**
 * "Generate your own code": a small mustache-like template engine over the schema.
 *
 *   {{name}}                 value (dotted paths allowed: {{table.name}})
 *   {{#list}} … {{/list}}    repeat for each element (or render once when truthy)
 *   {{^list}} … {{/list}}    render when empty / false
 *   {{! comment }}
 * Inside a list: {{@index}} (0-based), {{@number}} (1-based), {{#@first}}, {{^@last}} …
 * No HTML escaping: the output is source code.
 */
import type { CodegenContext } from './generators';
import { ablType, className, initialLiteral } from './generators';

type Scope = Record<string, unknown>;

function lookup(stack: Scope[], name: string): unknown {
  if (name === '.') return stack[stack.length - 1]?.['.'] ?? stack[stack.length - 1];
  const [head, ...rest] = name.split('.');
  for (let i = stack.length - 1; i >= 0; i--) {
    const s = stack[i];
    if (s && typeof s === 'object' && head in s) {
      let v: unknown = s[head];
      for (const r of rest) v = v && typeof v === 'object' ? (v as Scope)[r] : undefined;
      return v;
    }
  }
  return undefined;
}

interface Token {
  type: 'text' | 'var' | 'section' | 'inverted' | 'close' | 'comment';
  value: string;
}

function tokenize(tpl: string): Token[] {
  const out: Token[] = [];
  const re = /\{\{\s*([#^/!]?)\s*([^}]*?)\s*\}\}/g;
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(tpl))) {
    if (m.index > last) out.push({ type: 'text', value: tpl.slice(last, m.index) });
    const kind = m[1];
    out.push({ type: kind === '#' ? 'section' : kind === '^' ? 'inverted' : kind === '/' ? 'close' : kind === '!' ? 'comment' : 'var', value: m[2] });
    last = re.lastIndex;
  }
  if (last < tpl.length) out.push({ type: 'text', value: tpl.slice(last) });
  return out;
}

interface Node {
  type: 'text' | 'var' | 'section' | 'inverted';
  value: string;
  children?: Node[];
}

function parse(tokens: Token[]): Node[] {
  const root: Node[] = [];
  const stack: { node: Node; children: Node[] }[] = [];
  const target = () => (stack.length ? stack[stack.length - 1].children : root);
  for (const t of tokens) {
    if (t.type === 'comment') continue;
    if (t.type === 'section' || t.type === 'inverted') {
      const node: Node = { type: t.type, value: t.value, children: [] };
      target().push(node);
      stack.push({ node, children: node.children! });
    } else if (t.type === 'close') {
      const open = stack.pop();
      if (!open || open.node.value !== t.value) throw new Error(`template: unexpected {{/${t.value}}}${open ? ` (open section is ${open.node.value})` : ''}`);
    } else target().push({ type: t.type, value: t.value });
  }
  if (stack.length) throw new Error(`template: section {{#${stack[stack.length - 1].node.value}}} is not closed`);
  return root;
}

function render(nodes: Node[], stack: Scope[]): string {
  let out = '';
  for (const n of nodes) {
    if (n.type === 'text') out += n.value;
    else if (n.type === 'var') {
      const v = lookup(stack, n.value);
      out += v === undefined || v === null ? '' : String(v);
    } else {
      const v = lookup(stack, n.value);
      const truthy = Array.isArray(v) ? v.length > 0 : !!v;
      if (n.type === 'inverted') {
        if (!truthy) out += render(n.children!, stack);
      } else if (Array.isArray(v)) {
        v.forEach((item, i) => {
          const meta: Scope = { '@index': i, '@number': i + 1, '@first': i === 0, '@last': i === v.length - 1 };
          const scope = item && typeof item === 'object' ? { ...meta, ...(item as Scope) } : { ...meta, '.': item };
          out += render(n.children!, [...stack, scope]);
        });
      } else if (truthy) out += render(n.children!, typeof v === 'object' ? [...stack, v as Scope] : stack);
    }
  }
  return out;
}

export function renderTemplate(template: string, data: Scope): string {
  return render(parse(tokenize(template)), [data]);
}

/** Data model available to user templates */
export function templateModel(ctx: CodegenContext): Scope {
  const fields = [...ctx.fields]
    .sort((a, b) => a.order - b.order)
    .map((f) => ({
      ...f,
      ablType: ablType(f.type),
      shortType: ablType(f.type, true),
      isExtent: f.extent > 0,
      isLob: ['blob', 'clob'].includes(f.type.toLowerCase()),
      isCharacter: f.type.toLowerCase() === 'character',
      initialLiteral: initialLiteral(f) ?? '',
      elements: f.extent > 0 ? Array.from({ length: f.extent }, (_, i) => ({ element: i + 1 })) : [],
    }));
  const primary = ctx.indexes.find((i) => i.primary);
  return {
    db: ctx.db,
    table: { ...ctx.table, className: className(ctx.table.name) },
    tableName: ctx.table.name,
    fields,
    indexes: ctx.indexes.map((i) => ({ ...i, fieldNames: i.fields.map((f) => f.name).join(', ') })),
    primaryIndex: primary,
    where: ctx.where ?? '',
    date: new Date().toISOString().slice(0, 10),
  };
}

/** Output extension of a template file: "dataset.i.tpl" → "i", "x.tpl" → "p" */
export function templateExtension(fileName: string): string {
  const base = fileName.replace(/\.(tpl|template|mustache)$/i, '');
  const m = /\.([A-Za-z0-9]+)$/.exec(base);
  return m ? m[1] : 'p';
}
