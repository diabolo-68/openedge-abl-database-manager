/**
 * What to complete in OpenEdge SQL text: keywords, tables of PUB, columns of the tables of the statement, quoting of
 * names. Pure (unit tested).
 */
import { blankComments } from './statements';

export const SQL_KEYWORDS = [
  'SELECT', 'DISTINCT', 'TOP', 'FROM', 'WHERE', 'AND', 'OR', 'NOT', 'IN', 'EXISTS', 'BETWEEN', 'LIKE', 'IS', 'NULL', 'AS',
  'JOIN', 'INNER', 'LEFT', 'RIGHT', 'OUTER', 'ON', 'GROUP', 'BY', 'HAVING', 'ORDER', 'ASC', 'DESC', 'UNION', 'ALL',
  'INSERT', 'INTO', 'VALUES', 'UPDATE', 'SET', 'DELETE', 'CASE', 'WHEN', 'THEN', 'ELSE', 'END', 'COUNT', 'SUM', 'AVG',
  'MIN', 'MAX', 'CAST', 'COALESCE', 'IFNULL', 'NVL', 'UPPER', 'LOWER', 'SUBSTRING', 'CONCAT', 'TRIM', 'CURDATE', 'NOW',
  'YEAR', 'MONTH', 'DAYOFMONTH', 'OFFSET', 'FETCH', 'FIRST', 'NEXT', 'ROWS', 'ONLY', 'WITH', 'NOLOCK', 'COMMIT', 'ROLLBACK',
  'GRANT', 'REVOKE', 'CREATE', 'ALTER', 'DROP', 'TABLE', 'INDEX', 'VIEW', 'PRO_SQL_WIDTH', 'STATISTICS',
];

/** Words that cannot be used as plain identifiers in OpenEdge SQL (tables named Order, User… need quotes) */
const RESERVED = new Set([
  ...SQL_KEYWORDS,
  'USER', 'DATE', 'TIME', 'TIMESTAMP', 'LEVEL', 'SIZE', 'NUMBER', 'COMMENT', 'CHECK', 'DEFAULT', 'KEY', 'PRIMARY', 'FOREIGN',
  'REFERENCES', 'UNIQUE', 'CONSTRAINT', 'COLUMN', 'VALUE', 'ROW', 'ROWID', 'PUBLIC', 'SCHEMA', 'OPTION', 'PRIVILEGES',
  'FOR', 'OF', 'TO', 'ANY', 'SOME', 'CURRENT', 'CURSOR', 'DECLARE', 'DECIMAL', 'INTEGER', 'CHARACTER', 'VARCHAR', 'CHAR',
]);

/** A name as written in SQL: plain when it can be, else in double quotes */
export function sqlName(name: string): string {
  return /^[A-Za-z][A-Za-z0-9_]*$/.test(name) && !RESERVED.has(name.toUpperCase()) ? name : `"${name.replace(/"/g, '""')}"`;
}

/** "Cust-Num" → Cust-Num, CustNum → CustNum */
export function unquote(name: string): string {
  return /^".*"$/.test(name) ? name.slice(1, -1).replace(/""/g, '"') : name;
}

export interface TableUse {
  /** table name as in the schema (unquoted) */
  table: string;
  alias?: string;
}

const NAME = String.raw`(?:"(?:[^"]|"")+"|[A-Za-z_][\w$#-]*)`;

/** Tables of a statement: after FROM (comma lists), JOIN, UPDATE, INTO, with their aliases */
export function tablesInStatement(sql: string): TableUse[] {
  const code = blankComments(sql);
  const out: TableUse[] = [];
  const add = (ref: string, alias?: string) => {
    const parts = ref.split('.').map((p) => p.trim());
    const table = unquote(parts[parts.length - 1]);
    const a = alias && !RESERVED.has(alias.toUpperCase()) ? unquote(alias) : undefined;
    if (!out.some((t) => t.table.toLowerCase() === table.toLowerCase() && t.alias === a)) out.push({ table, alias: a });
  };
  const item = new RegExp(String.raw`(${NAME}(?:\s*\.\s*${NAME})?)(?:\s+(?:AS\s+)?(${NAME}))?`, 'iy');
  const starts = new RegExp(String.raw`\b(FROM|JOIN|UPDATE|INTO)\s+`, 'gi');
  let m: RegExpExecArray | null;
  while ((m = starts.exec(code))) {
    let pos = m.index + m[0].length;
    for (;;) {
      item.lastIndex = pos;
      const it = item.exec(code);
      if (!it) break;
      add(it[1], it[2]);
      pos = item.lastIndex;
      // a comma list only after FROM
      const comma = /^\s*,\s*/.exec(code.slice(pos));
      if (m[1].toUpperCase() !== 'FROM' || !comma) break;
      pos += comma[0].length;
    }
  }
  return out;
}

export type CompletionContext =
  | { kind: 'table' }
  | { kind: 'column'; qualifier: string }
  | { kind: 'any' };

/** What fits at the end of `before` (the statement up to the cursor) */
export function completionContext(before: string): CompletionContext {
  const code = blankComments(before);
  // inside a string: nothing
  if (((code.match(/'/g) ?? []).length & 1) === 1) return { kind: 'any' };
  const dotted = new RegExp(String.raw`(${NAME})\s*\.\s*"?[\w$#-]*$`).exec(code);
  if (dotted) {
    const q = unquote(dotted[1]);
    return q.toUpperCase() === 'PUB' ? { kind: 'table' } : { kind: 'column', qualifier: q };
  }
  // a table right after FROM / JOIN / UPDATE / INTO / TABLE, or after a comma of a FROM list
  const keywords = [...code.matchAll(/\b(FROM|JOIN|UPDATE|INTO|TABLE|WHERE|SELECT|SET|ON|BY|AND|OR|HAVING|VALUES)\b/gi)];
  const last = keywords[keywords.length - 1];
  if (last && /^(FROM|JOIN|UPDATE|INTO|TABLE)$/i.test(last[1])) {
    const rest = code.slice(last.index + last[0].length);
    const item = String.raw`${NAME}(?:\s*\.\s*${NAME})?(?:\s+(?:AS\s+)?${NAME})?`;
    const list = /^from$/i.test(last[1]) ? String.raw`(?:\s*${item}\s*,)*` : '';
    if (new RegExp(String.raw`^${list}\s+"?[\w$#-]*$|^${list}\s*"?[\w$#-]*$`, 'i').test(rest) && /\s/.test(rest.slice(0, 1) || ' ')) return { kind: 'table' };
  }
  return { kind: 'any' };
}

/** The table a qualifier stands for: an alias or a table of the statement, else the qualifier itself */
export function resolveQualifier(qualifier: string, tables: TableUse[]): string {
  const q = qualifier.toLowerCase();
  return tables.find((t) => t.alias?.toLowerCase() === q)?.table ?? tables.find((t) => t.table.toLowerCase() === q)?.table ?? qualifier;
}

/** The identifier at an offset (quoted or not) and its qualifier, for hovers */
export function identifierAt(line: string, ch: number): { name: string; qualifier?: string } | undefined {
  const re = new RegExp(String.raw`(?:(${NAME})\s*\.\s*)?(${NAME})`, 'g');
  let m: RegExpExecArray | null;
  while ((m = re.exec(line))) {
    const nameStart = m.index + m[0].length - m[2].length;
    if (ch >= nameStart && ch <= m.index + m[0].length) return { name: unquote(m[2]), qualifier: m[1] ? unquote(m[1]) : undefined };
    if (m[1] && ch >= m.index && ch < m.index + m[1].length) return { name: unquote(m[1]) };
  }
  return undefined;
}
