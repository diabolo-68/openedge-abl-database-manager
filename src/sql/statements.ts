/**
 * OpenEdge SQL text: statements of a script, the statement under the cursor, comments, `:name` parameters, the
 * `-- @db` header and the read-only check. Pure (unit tested).
 */

export interface SqlStatement {
  /** text without the trailing ; */
  text: string;
  /** offsets in the script: start of the first character, end after the last one (before the ;) */
  start: number;
  end: number;
}

type Scan = (i: number, kind: 'code' | 'string' | 'identifier' | 'comment') => void;

/** Walks the text, telling for each character whether it is code, in a 'string', a "quoted identifier" or a comment */
function scan(text: string, visit: Scan): void {
  let i = 0;
  while (i < text.length) {
    const c = text[i];
    const n = text[i + 1];
    if (c === '-' && n === '-') {
      while (i < text.length && text[i] !== '\n') visit(i++, 'comment');
    } else if (c === '/' && n === '*') {
      visit(i++, 'comment');
      visit(i++, 'comment');
      while (i < text.length && !(text[i] === '*' && text[i + 1] === '/')) visit(i++, 'comment');
      if (i < text.length) {
        visit(i++, 'comment');
        visit(i++, 'comment');
      }
    } else if (c === "'" || c === '"') {
      const kind = c === "'" ? 'string' : 'identifier';
      visit(i++, kind);
      while (i < text.length) {
        if (text[i] === c && text[i + 1] === c) {
          visit(i++, kind);
          visit(i++, kind);
        } else if (text[i] === c) {
          visit(i++, kind);
          break;
        } else visit(i++, kind);
      }
    } else visit(i++, 'code');
  }
}

/** The text with the comments replaced by spaces (offsets unchanged) */
export function blankComments(text: string): string {
  // code units (split('')), so the offsets are the ones of the text
  const out = text.split('');
  scan(text, (i, kind) => {
    if (kind === 'comment' && out[i] !== '\n') out[i] = ' ';
  });
  return out.join('');
}

/** The statements of a script, split on ; outside strings, quoted identifiers and comments; empty ones dropped */
export function splitStatements(text: string): SqlStatement[] {
  const ends: number[] = [];
  scan(text, (i, kind) => {
    if (kind === 'code' && text[i] === ';') ends.push(i);
  });
  const result: SqlStatement[] = [];
  let from = 0;
  for (const end of [...ends, text.length]) {
    const part = text.slice(from, end);
    const code = blankComments(part);
    if (code.trim()) {
      const lead = part.length - part.trimStart().length;
      const trail = part.length - part.trimEnd().length;
      result.push({ text: part.trim(), start: from + lead, end: end - trail });
    }
    from = end + 1;
  }
  return result;
}

/** The statement at an offset: the one that contains it, else the nearest one before it (the cursor after a ;) */
export function statementAt(text: string, offset: number): SqlStatement | undefined {
  const all = splitStatements(text);
  return all.find((s) => offset >= s.start && offset <= s.end) ?? [...all].reverse().find((s) => s.end <= offset) ?? all[0];
}

/** true for a statement a read-only database accepts: SELECT (not FOR UPDATE) or VALUES */
export function isReadOnlyStatement(sql: string): boolean {
  const code = blankComments(sql).trim();
  return /^(select|values)\b/i.test(code) && !/\bfor\s+update\b/i.test(maskLiterals(code));
}

/** Strings and quoted identifiers replaced by spaces, so keywords inside them are not seen */
function maskLiterals(text: string): string {
  const out = text.split('');
  scan(text, (i, kind) => {
    if (kind === 'string' || kind === 'identifier') out[i] = ' ';
  });
  return out.join('');
}

/** First keyword of a statement, upper case (SELECT, UPDATE, …) */
export function statementKind(sql: string): string {
  return /^\s*([A-Za-z]+)/.exec(blankComments(sql))?.[1].toUpperCase() ?? '';
}

export interface Parameterized {
  /** the statement with ? instead of the :name placeholders */
  sql: string;
  /** names in the order of the ? marks (a name used twice appears twice) */
  names: string[];
}

/** :name placeholders (outside strings, identifiers and comments) → ? marks for a prepared statement */
export function parameters(sql: string): Parameterized {
  const code: boolean[] = [];
  scan(sql, (i, kind) => (code[i] = kind === 'code'));
  let out = '';
  const names: string[] = [];
  let i = 0;
  while (i < sql.length) {
    if (code[i] && sql[i] === ':' && /[A-Za-z_]/.test(sql[i + 1] ?? '') && sql[i - 1] !== ':') {
      let j = i + 1;
      while (j < sql.length && code[j] && /[A-Za-z0-9_]/.test(sql[j])) j++;
      names.push(sql.slice(i + 1, j));
      out += '?';
      i = j;
    } else out += sql[i++];
  }
  return { sql: out, names };
}

/** The distinct parameter names of a statement, in order of appearance */
export function parameterNames(sql: string): string[] {
  return [...new Set(parameters(sql).names)];
}

/** Value of a parameter typed by the user: a number when it looks like one, else the text; empty → null */
export function parameterValue(text: string): string | number | null {
  const t = text.trim();
  if (t === '' || t === '?') return null;
  if (/^-?\d+(\.\d+)?$/.test(t) && Number.isFinite(Number(t)) && Math.abs(Number(t)) <= Number.MAX_SAFE_INTEGER) return Number(t);
  return text;
}

/** The database named in a `-- @db name` (or `-- @db project/name`) comment in the first lines of a script */
export function headerDatabase(text: string): { project?: string; db: string } | undefined {
  for (const line of text.split(/\r?\n/).slice(0, 10)) {
    const m = /^\s*--\s*@db\s+(\S+)/i.exec(line);
    if (m) {
      const [a, b] = m[1].split('/');
      return b ? { project: a, db: b } : { db: a };
    }
    if (line.trim() && !line.trim().startsWith('--')) break;
  }
  return undefined;
}

/** The driver's prefixes ([DataDirect][OpenEdge JDBC Driver][OpenEdge]) removed from an error message */
export function cleanSqlError(message: string): string {
  return message.replace(/^(\[[^\]]*\])+\s*/, '').trim();
}

/** A hint for errors OpenEdge SQL users often meet */
export function sqlErrorHint(message: string): string | undefined {
  if (/max length or precision|exceeding its max length/i.test(message))
    return 'A value is wider than the SQL width of its column (ABL allows it). Fix the widths with dbtool (option "SQL Width & Date Scan w/Report Option") or ALTER TABLE … ALTER COLUMN … SET PRO_SQL_WIDTH.';
  if (/access denied|authentication|password/i.test(message)) return 'Check the user ID and password (ABL Database Manager: Set SQL User ID and Password…).';
  if (/connection refused|connect timed out|unable to connect|network/i.test(message))
    return 'Is the database server running with a SQL broker (-ServerType SQL or BOTH) on that port?';
  if (/insufficient|no permission|privilege/i.test(message)) return 'The SQL user needs a GRANT for this table (or DBA rights).';
  return undefined;
}

/** "SELECT * FROM PUB."Customer"" for a table, with the column list when given */
export function quoteIdentifier(name: string): string {
  return `"${name.replace(/"/g, '""')}"`;
}

export function selectStatement(table: string, columns?: string[], top = 100): string {
  const cols = columns?.length ? columns.map((c) => `  ${quoteIdentifier(c)}`).join(',\n') : '  *';
  return `SELECT TOP ${top}\n${cols}\nFROM PUB.${quoteIdentifier(table)}`;
}

/** The plan of the last statement of the connection (OpenEdge keeps the plans of the session in _Sql_Qplan) */
export const QPLAN_SQL = 'SELECT "_Description" AS "Plan" FROM PUB."_Sql_Qplan" WHERE "_Pnumber" = (SELECT MAX("_Pnumber") FROM PUB."_Sql_Qplan" WHERE "_Ptype" > 0)';

/** Refreshes the statistics the SQL optimizer uses for a table */
export function updateStatisticsSql(table: string): string {
  return `UPDATE TABLE STATISTICS AND INDEX STATISTICS AND ALL COLUMN STATISTICS FOR PUB.${quoteIdentifier(table)}`;
}
