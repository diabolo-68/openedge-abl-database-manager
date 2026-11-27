import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AblBackend } from '../../src/backend/backendClient';
import { CodegenContext, GENERATORS, className } from '../../src/codegen/generators';
import { renderTemplate, templateModel } from '../../src/codegen/templateEngine';
import type { FieldInfo, IndexInfo, TableInfo } from '../../src/schema/types';
import { dlc, startBackend } from './fixture';

interface CompileResult {
  ok: boolean;
  messages: { row: number; message: string }[];
}

describe.skipIf(!dlc)('code generation compiles (phase 7)', () => {
  let b: AblBackend;
  const db = 's2k';
  beforeAll(async () => {
    b = await startBackend('integration-codegen');
  });
  afterAll(async () => b?.stop());

  async function context(table: string, extra: Partial<CodegenContext> = {}): Promise<CodegenContext> {
    const tables = await b.request<TableInfo[]>('schema.getTables', { db });
    return {
      db,
      table: tables.find((t) => t.name.toLowerCase() === table.toLowerCase())!,
      fields: await b.request<FieldInfo[]>('schema.getFields', { db, table }),
      indexes: await b.request<IndexInfo[]>('schema.getIndexes', { db, table }),
      ...extra,
    };
  }

  const compile = (code: string, ext: string, cls?: string) => b.request<CompileResult>('session.compileCheck', { code, ext, className: cls });

  it('reports compile errors with row numbers', async () => {
    const r = await compile('define variable x as integer no-undo.\nx = "a" +.\n', 'p');
    expect(r.ok).toBe(false);
    expect(r.messages.some((m) => m.row === 2)).toBe(true);
  });

  for (const table of ['Customer', 'Salesrep', 'Order', 'Employee']) {
    for (const g of GENERATORS) {
      for (const abbreviate of [false, true]) {
        it(`${g.id} for ${table}${abbreviate ? ' (abbreviated types)' : ''} compiles`, async () => {
          const ctx = await context(table, table === 'Customer' ? { where: 'Customer.Country = "USA"', sort: [{ field: 'Name', desc: true }] } : {});
          const generated = g.generate(ctx, { abbreviate, style: 'full' });
          // the ASSIGN snippet needs a record in scope
          const code = g.id === 'assign' ? `create ${db}.${ctx.table.name}.\n${generated}` : generated;
          const r = await compile(code, g.id === 'assign' ? 'p' : g.ext, className(table));
          expect(r.messages.filter((m) => r.ok === false).map((m) => `${m.row}: ${m.message}`).join('\n'), code).toBe('');
          expect(r.ok).toBe(true);
        });
      }
    }
  }

  it('temp-table LIKE style compiles', async () => {
    const ctx = await context('Customer');
    const g = GENERATORS.find((x) => x.id === 'temp-table')!;
    expect((await compile(g.generate(ctx, { style: 'like' }), 'i')).ok).toBe(true);
    expect((await compile(g.generate(ctx, { style: 'like', includeIndexes: false }), 'i')).ok).toBe(true);
  });

  it('a user template rendered from the schema compiles', async () => {
    const tpl = [
      'define temp-table tt{{tableName}} no-undo',
      '{{#fields}}{{^isLob}}  field {{name}} as {{ablType}}{{#isExtent}} extent {{extent}}{{/isExtent}}',
      '{{/isLob}}{{/fields}}  .',
      'for each {{db}}.{{tableName}} no-lock:',
      '  create tt{{tableName}}.',
      '  buffer-copy {{tableName}} to tt{{tableName}}.',
      'end.',
    ].join('\n');
    const code = renderTemplate(tpl, templateModel(await context('Salesrep')));
    expect(code).toContain('field MonthQuota as integer extent 12');
    expect((await compile(code, 'p')).ok).toBe(true);
  });
});
