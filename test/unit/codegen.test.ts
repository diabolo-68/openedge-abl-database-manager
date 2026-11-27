import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import { CodegenContext, GENERATORS, ablString, ablType, className, generatorById, initialLiteral } from '../../src/codegen/generators';
import { renderTemplate, templateExtension, templateModel } from '../../src/codegen/templateEngine';
import { listTemplates } from '../../src/codegen/templateFiles';
import type { FieldInfo, IndexInfo, TableInfo } from '../../src/schema/types';

const field = (name: string, type: string, order: number, extra: Partial<FieldInfo> = {}): FieldInfo => ({
  name,
  type,
  order,
  extent: 0,
  format: type === 'character' ? 'x(20)' : type === 'logical' ? 'yes/no' : type === 'date' ? '99/99/9999' : '>>>>9',
  label: name,
  columnLabel: name,
  mandatory: false,
  initial: type === 'character' ? '' : type === 'logical' ? 'no' : type === 'date' ? '?' : '0',
  description: '',
  help: '',
  caseSensitive: false,
  ...extra,
});

const ctx: CodegenContext = {
  db: 's2k',
  table: { name: 'Customer', label: 'Customer', description: '', dumpName: 'customer', hidden: false, frozen: false, number: 2, system: false, vst: false } as TableInfo,
  fields: [
    field('Name', 'character', 20, { label: 'Name', columnLabel: 'Cust Name', initial: 'New "one"' }),
    field('CustNum', 'integer', 10, { mandatory: true, label: 'Cust Num' }),
    field('Balance', 'decimal', 30, { decimals: 2, format: '->,>>>,>>9.99' }),
    field('Active', 'logical', 40, { initial: 'yes' }),
    field('Since', 'date', 50, { initial: 'TODAY' }),
    field('Quota', 'integer', 60, { extent: 3 }),
    field('Photo', 'blob', 70, { format: '' }),
  ],
  indexes: [
    { name: 'Name', primary: false, unique: false, active: true, word: false, description: '', fields: [{ name: 'Name', descending: false, abbreviate: false }] },
    { name: 'CustNum', primary: true, unique: true, active: true, word: false, description: '', fields: [{ name: 'CustNum', descending: false, abbreviate: false }] },
    { name: 'Comments', primary: false, unique: false, active: true, word: true, description: '', fields: [{ name: 'Name', descending: false, abbreviate: false }] },
    { name: 'BalanceDesc', primary: false, unique: false, active: true, word: false, description: '', fields: [{ name: 'Balance', descending: true, abbreviate: false }] },
  ] as IndexInfo[],
  where: 'Customer.Balance > 0',
  sort: [{ field: 'Name', desc: true }],
};

describe('code generators (snapshots)', () => {
  for (const g of GENERATORS) {
    it(`${g.id}`, () => expect(g.generate(ctx, { style: 'full' })).toMatchSnapshot());
  }
  it('temp-table LIKE', () => expect(generatorById('temp-table')!.generate(ctx, { style: 'like' })).toMatchSnapshot());
  it('temp-table with abbreviated types, no indexes, own prefix', () =>
    expect(generatorById('temp-table')!.generate(ctx, { style: 'full', abbreviate: true, includeIndexes: false, prefix: 'b' })).toMatchSnapshot());

  it('writes index flags in ABL order (IS UNIQUE PRIMARY WORD-INDEX)', () => {
    const tt = generatorById('temp-table')!.generate(ctx, { style: 'full' });
    expect(tt).toContain('index CustNum is unique primary CustNum');
    expect(tt).toContain('index Comments is word-index Name');
    expect(tt).toContain('index BalanceDesc Balance descending');
  });

  it('uses the query of the panel in FOR EACH', () => {
    expect(generatorById('for-each')!.generate(ctx, {})).toContain('for each s2k.Customer no-lock\n    where Customer.Balance > 0 by Customer.Name descending:');
    expect(generatorById('for-each')!.generate({ ...ctx, where: undefined, sort: undefined, by: 'name' }, { qualify: false })).toContain('for each Customer no-lock by name:');
  });

  it('skips Find / Save / Delete without a unique index', () => {
    const code = generatorById('active-record')!.generate({ ...ctx, indexes: [] }, {});
    expect(code).toContain('has no unique index');
    expect(code).not.toContain('method public static');
  });
});

describe('generator helpers', () => {
  it('maps types', () => {
    expect(ablType('CHARACTER', true)).toBe('char');
    expect(ablType('int64', true)).toBe('int64');
    expect(ablType('decimal')).toBe('decimal');
  });
  it('builds initial literals', () => {
    expect(initialLiteral(field('a', 'character', 1, { initial: 'x"y' }))).toBe('"x~"y"');
    expect(initialLiteral(field('a', 'character', 1, { initial: '' }))).toBeUndefined();
    expect(initialLiteral(field('a', 'integer', 1, { initial: '?' }))).toBe('?');
    expect(initialLiteral(field('a', 'logical', 1, { initial: 'yes' }))).toBe('yes');
    expect(initialLiteral(field('a', 'date', 1, { initial: 'today' }))).toBe('today');
    expect(initialLiteral(field('a', 'blob', 1, { initial: '?' }))).toBeUndefined();
  });
  it('makes class names', () => {
    expect(className('Customer')).toBe('CustomerRecord');
    expect(className('order-line')).toBe('OrderLineRecord');
    expect(className('2fa')).toBe('T2faRecord');
  });
  it('escapes ABL strings', () => expect(ablString('a~b{c}')).toBe('"a~~b~{c}"'));
});

describe('template engine', () => {
  it('renders variables, dotted paths, sections and inverted sections', () => {
    const out = renderTemplate('{{a}} {{o.b}} {{#list}}[{{.}}{{^@last}},{{/@last}}]{{/list}}{{^empty}} none{{/empty}}{{! hidden }}', {
      a: 1,
      o: { b: 'x' },
      list: ['p', 'q'],
      empty: [],
    });
    expect(out).toBe('1 x [p,][q] none');
  });

  it('exposes @index / @number / @first and outer scopes', () => {
    expect(renderTemplate('{{#xs}}{{@number}}:{{name}}@{{t}}{{#@first}}!{{/@first}} {{/xs}}', { t: 'T', xs: [{ name: 'a' }, { name: 'b' }] })).toBe('1:a@T! 2:b@T ');
  });

  it('reports unbalanced sections', () => {
    expect(() => renderTemplate('{{#a}}x', {})).toThrow(/not closed/);
    expect(() => renderTemplate('{{#a}}x{{/b}}', {})).toThrow(/unexpected/);
  });

  it('builds a model with field helpers', () => {
    const m = templateModel(ctx) as { fields: { name: string; shortType: string; isExtent: boolean; elements: unknown[] }[]; table: { className: string } };
    expect(m.fields.map((f) => f.name)).toEqual(['CustNum', 'Name', 'Balance', 'Active', 'Since', 'Quota', 'Photo']);
    expect(m.fields[0].shortType).toBe('int');
    expect(m.fields[5].elements).toHaveLength(3);
    expect(m.table.className).toBe('CustomerRecord');
    expect(renderTemplate('{{#fields}}{{#isExtent}}{{#elements}}{{name}}[{{element}}] {{/elements}}{{/isExtent}}{{/fields}}', m)).toBe('Quota[1] Quota[2] Quota[3] ');
  });

  it('derives the output extension from the template name', () => {
    expect(templateExtension('dataset.i.tpl')).toBe('i');
    expect(templateExtension('Thing.cls.mustache')).toBe('cls');
    expect(templateExtension('x.tpl')).toBe('p');
  });

  it('lists template files', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ddtpl-'));
    fs.writeFileSync(path.join(dir, 'b.p.tpl'), '');
    fs.writeFileSync(path.join(dir, 'a.i.template'), '');
    fs.writeFileSync(path.join(dir, 'readme.md'), '');
    expect(listTemplates(dir)).toEqual(['a.i.template', 'b.p.tpl']);
    expect(listTemplates(path.join(dir, 'missing'))).toEqual([]);
  });
});
