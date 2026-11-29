/**
 * Help in .sql editors bound to a database: completion of keywords, PUB tables and the columns of the tables of the
 * statement (names quoted when they need it), and hovers with the schema of a table or column. The schema comes from
 * the ABL schema cache of the database (the same tables and fields as SQL sees them).
 */
import * as vscode from 'vscode';
import type { FieldInfo, TableInfo } from '../schema/types';
import type { Logger } from '../util/logger';
import { SQL_KEYWORDS, completionContext, identifierAt, resolveQualifier, sqlName, tablesInStatement } from './sqlCompletion';
import { statementAt } from './statements';
import type { SqlWorkbench } from './sqlWorkbench';

function fieldDoc(table: string, f: FieldInfo): vscode.MarkdownString {
  const md = new vscode.MarkdownString();
  md.appendMarkdown(`**${table}.${f.name}** · ${f.type}${f.extent ? `[${f.extent}]` : ''}${f.mandatory ? ' · mandatory' : ''}\n\n`);
  const rows = [
    ['Label', f.label],
    ['Format', f.format],
    ['SQL width', f.sqlWidth ? String(f.sqlWidth) : ''],
    ['Initial', f.initial],
    ['Description', f.description],
  ].filter(([, v]) => v);
  for (const [k, v] of rows) md.appendMarkdown(`${k}: ${v.replace(/[\\`*_{}[\]()#+\-.!|<>]/g, '\\$&')}  \n`);
  if (f.extent) md.appendMarkdown('\nIn SQL, an extent field is one column (values separated by `;`).');
  return md;
}

function tableDoc(t: TableInfo, fields?: FieldInfo[]): vscode.MarkdownString {
  const md = new vscode.MarkdownString();
  md.appendMarkdown(`**PUB.${sqlName(t.name)}**${t.label && t.label !== t.name ? ` · ${t.label}` : ''}${t.hidden ? ' · hidden' : ''}\n\n`);
  if (t.description) md.appendText(`${t.description}\n\n`);
  if (fields) md.appendMarkdown(`${fields.length} columns: ${fields.slice(0, 20).map((f) => `\`${f.name}\``).join(', ')}${fields.length > 20 ? ', …' : ''}`);
  return md;
}

export function registerSqlLanguage(workbench: SqlWorkbench, logger: Logger): vscode.Disposable[] {
  const schemaOf = (doc: vscode.TextDocument) => {
    const t = workbench.targetOf(doc);
    return t && { schema: t.session.schema, db: t.db, session: t.session };
  };

  const completion: vscode.CompletionItemProvider = {
    async provideCompletionItems(doc, pos) {
      const items: vscode.CompletionItem[] = [];
      const offset = doc.offsetAt(pos);
      const text = doc.getText();
      const stmt = statementAt(text, offset);
      const before = stmt && offset >= stmt.start ? text.slice(stmt.start, offset) : text.slice(0, offset);
      const ctx = completionContext(before);
      const s = schemaOf(doc);
      // the word being typed, with an opening quote: replaced as a whole
      // (a regex that can match nothing is refused by VS Code: + not *)
      const word = doc.getWordRangeAtPosition(pos, /"?[\w$#-]+"?/);
      try {
        if (s) await s.session.ensureStarted();
        if (s && ctx.kind === 'table') {
          for (const t of await s.schema.tables(s.db)) {
            const item = new vscode.CompletionItem({ label: t.name, description: t.label !== t.name ? t.label : undefined }, vscode.CompletionItemKind.Struct);
            item.insertText = sqlName(t.name);
            item.filterText = t.name;
            item.range = word;
            item.documentation = tableDoc(t);
            items.push(item);
          }
          return items;
        }
        const tables = tablesInStatement(stmt?.text ?? before);
        if (s && ctx.kind === 'column') {
          const table = resolveQualifier(ctx.qualifier, tables);
          for (const f of await s.schema.fields(s.db, table).catch(() => [] as FieldInfo[])) {
            const item = new vscode.CompletionItem({ label: f.name, description: f.type }, vscode.CompletionItemKind.Field);
            item.insertText = sqlName(f.name);
            item.filterText = f.name;
            item.range = word;
            item.documentation = fieldDoc(table, f);
            items.push(item);
          }
          return items;
        }
        if (s) {
          // the columns of the tables of the statement first, then the tables
          for (const t of tables) {
            for (const f of await s.schema.fields(s.db, t.table).catch(() => [] as FieldInfo[])) {
              const item = new vscode.CompletionItem({ label: f.name, description: `${t.table} · ${f.type}` }, vscode.CompletionItemKind.Field);
              item.insertText = sqlName(f.name);
              item.filterText = f.name;
              item.sortText = `0${f.name}`;
              item.range = word;
              item.documentation = fieldDoc(t.table, f);
              items.push(item);
            }
          }
          for (const t of await s.schema.tables(s.db)) {
            const item = new vscode.CompletionItem(t.name, vscode.CompletionItemKind.Struct);
            item.insertText = sqlName(t.name);
            item.sortText = `2${t.name}`;
            item.range = word;
            items.push(item);
          }
        }
      } catch (e) {
        logger.debug(`SQL completion: ${(e as Error).message}`);
      }
      for (const k of SQL_KEYWORDS) {
        const item = new vscode.CompletionItem(k, vscode.CompletionItemKind.Keyword);
        item.sortText = `1${k}`;
        items.push(item);
      }
      return items;
    },
  };

  const hover: vscode.HoverProvider = {
    async provideHover(doc, pos) {
      const s = schemaOf(doc);
      if (!s) return undefined;
      const id = identifierAt(doc.lineAt(pos.line).text, pos.character);
      if (!id || id.name.toUpperCase() === 'PUB') return undefined;
      try {
        if (s.session.state !== 'ready') return undefined;
        const stmt = statementAt(doc.getText(), doc.offsetAt(pos));
        const tables = tablesInStatement(stmt?.text ?? '');
        if (id.qualifier && id.qualifier.toUpperCase() !== 'PUB') {
          const table = resolveQualifier(id.qualifier, tables);
          const f = (await s.schema.fields(s.db, table)).find((x) => x.name.toLowerCase() === id.name.toLowerCase());
          return f ? new vscode.Hover(fieldDoc(table, f)) : undefined;
        }
        const t = await s.schema.table(s.db, id.name);
        if (t) return new vscode.Hover(tableDoc(t, await s.schema.fields(s.db, t.name).catch(() => undefined)));
        for (const u of tables) {
          const f = (await s.schema.fields(s.db, u.table).catch(() => [] as FieldInfo[])).find((x) => x.name.toLowerCase() === id.name.toLowerCase());
          if (f) return new vscode.Hover(fieldDoc(u.table, f));
        }
      } catch (e) {
        logger.debug(`SQL hover: ${(e as Error).message}`);
      }
      return undefined;
    },
  };

  return [vscode.languages.registerCompletionItemProvider({ language: 'sql' }, completion, '.', '"'), vscode.languages.registerHoverProvider({ language: 'sql' }, hover)];
}
