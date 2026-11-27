import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import { exportData, importData, importKind, importReportMarkdown, prepareImport, Requester } from '../../src/export/exportService';
import { ablValue, fieldGroups, textExporter, xmlEscape } from '../../src/export/formats';
import { mapColumns, parseCsv, parseImportText } from '../../src/export/importParse';
import { expandTemplate, sanitizePath } from '../../src/export/template';
import { buildXlsx, columnLetter, crc32 } from '../../src/export/xlsx';
import type { QueryColumn, QueryRow } from '../../src/query/types';
import type { FieldInfo } from '../../src/schema/types';

const columns: QueryColumn[] = [
  { key: 'CustNum', field: 'CustNum', index: 0, type: 'integer', format: '>>>>9', label: 'Cust Num' },
  { key: 'Name', field: 'Name', index: 0, type: 'character', format: 'x(30)', label: 'Name' },
  { key: 'Active', field: 'Active', index: 0, type: 'logical', format: 'yes/no', label: '' },
  { key: 'Since', field: 'Since', index: 0, type: 'date', format: '99/99/9999', label: '' },
  { key: 'Q[1]', field: 'Q', index: 1, type: 'decimal', format: '>>9.99', label: '' },
  { key: 'Q[2]', field: 'Q', index: 2, type: 'decimal', format: '>>9.99', label: '' },
];
const rows: QueryRow[] = [
  { r: '0x1', i: 1, v: [1, 'Lift "Tours", Inc', true, '2024-01-31', 1.5, null], d: [] },
  { r: '0x2', i: 2, v: [2, 'Ürs <&>\nline', false, null, 0, 2], d: [] },
];
const ctx = { db: 's2k', table: 'Customer', columns };

function render(format: 'csv' | 'json' | 'xml' | 'html' | 'abl'): string {
  const e = textExporter(format, ctx);
  return e.begin() + e.rows(rows.slice(0, 1)) + e.rows(rows.slice(1)) + e.end();
}

describe('export formats (snapshots)', () => {
  it('CSV', () => expect(render('csv')).toMatchSnapshot());
  it('JSON folds extents into arrays', () => {
    const out = render('json');
    expect(JSON.parse(out)).toEqual([
      { CustNum: 1, Name: 'Lift "Tours", Inc', Active: true, Since: '2024-01-31', Q: [1.5, null] },
      { CustNum: 2, Name: 'Ürs <&>\nline', Active: false, Since: null, Q: [0, 2] },
    ]);
    expect(out).toMatchSnapshot();
  });
  it('XML', () => expect(render('xml')).toMatchSnapshot());
  it('HTML', () => expect(render('html')).toMatchSnapshot());
  it('ABL program', () => expect(render('abl')).toMatchSnapshot());

  it('produces a valid empty JSON array', () => {
    const e = textExporter('json', ctx);
    expect(JSON.parse(e.begin() + e.end())).toEqual([]);
  });

  it('builds ABL literals', () => {
    expect(ablValue('character', 'a"b~{c}\n')).toBe('"a~"b~~~{c}~n"');
    expect(ablValue('date', '2024-02-03')).toBe('date(2, 3, 2024)');
    expect(ablValue('logical', false)).toBe('false');
    expect(ablValue('integer', null)).toBe('?');
    expect(ablValue('datetime-tz', '2024-01-01T10:00:00.000+01:00')).toBe('datetime-tz("2024-01-01T10:00:00.000+01:00")');
  });

  it('groups extent columns per field', () => {
    expect(fieldGroups(columns).map((g) => [g.field, g.indexes])).toEqual([
      ['CustNum', [0]],
      ['Name', [1]],
      ['Active', [2]],
      ['Since', [3]],
      ['Q', [4, 5]],
    ]);
    expect(xmlEscape('a\u0001<')).toBe('a&lt;');
  });
});

describe('xlsx', () => {
  it('computes CRC32', () => expect(crc32(Buffer.from('123456789'))).toBe(0xcbf43926));
  it('names columns', () => expect([0, 25, 26, 27, 701, 702].map(columnLetter)).toEqual(['A', 'Z', 'AA', 'AB', 'ZZ', 'AAA']));

  it('writes a zip with the workbook parts, inline strings and numbers', () => {
    const buf = buildXlsx('Customer', columns, rows);
    expect(buf.readUInt32LE(0)).toBe(0x04034b50);
    const text = buf.toString('utf8');
    for (const part of ['[Content_Types].xml', 'xl/workbook.xml', 'xl/worksheets/sheet1.xml', 'xl/styles.xml', '_rels/.rels']) expect(text).toContain(part);
    expect(text).toContain('<c r="A2"><v>1</v></c>');
    expect(text).toContain('Lift &quot;Tours&quot;, Inc');
    expect(text).toContain('<autoFilter ref="A1:F3"/>');
    // end of central directory with 6 entries
    const eocd = buf.subarray(buf.length - 22);
    expect(eocd.readUInt32LE(0)).toBe(0x06054b50);
    expect(eocd.readUInt16LE(10)).toBe(6);
  });
});

describe('dump file template', () => {
  const now = new Date(2024, 2, 5, 7, 8, 9);
  it('expands tags and environment variables', () => {
    expect(expandTemplate('<DB>/<DUMPNAME>.<TIMESTAMP>.<EXT>', { db: 's2k', table: 'Customer', dumpName: 'customer', ext: 'd', now })).toBe('s2k/customer.20240305-070809.d');
    expect(expandTemplate('<DAYNAME>-<WEEKDAY>-<YEAR><MONTH><DAY>-${env:X}-<UNKNOWN>', { db: 'a', table: 'T', ext: 'csv', now, env: { X: 'y' } })).toBe('Tuesday-2-20240305-y-<UNKNOWN>');
    expect(expandTemplate('<DUMPNAME>.<EXT>', { db: 'a', table: 'OrderLine', ext: 'd' })).toBe('orderline.d');
  });
  it('sanitizes file names', () => {
    expect(sanitizePath('C:\\dump\\a<b>.d')).toBe('C:\\dump\\a_b_.d');
  });
});

describe('import parsing', () => {
  it('parses CSV with quotes, embedded newlines and auto-detected delimiter', () => {
    expect(parseCsv('a;b\n"x;1";"he said ""hi""\nthere"\r\n3;\n')).toEqual([
      ['a', 'b'],
      ['x;1', 'he said "hi"\nthere'],
      ['3', ''],
    ]);
    expect(parseCsv('a,b\n1,2', ',')).toEqual([
      ['a', 'b'],
      ['1', '2'],
    ]);
  });

  const fields = [
    { name: 'CustNum', type: 'integer', extent: 0, label: 'Cust Num' },
    { name: 'Name', type: 'character', extent: 0, label: 'Name' },
    { name: 'Q', type: 'decimal', extent: 2, label: '' },
    { name: 'Photo', type: 'blob', extent: 0, label: '' },
    { name: 'Since', type: 'date', extent: 0, label: '' },
  ] as FieldInfo[];

  it('maps headers to fields by name, label and extent element', () => {
    const m = mapColumns(['custnum', 'Name', 'Q[2]', 'Q[3]', 'Photo', 'Cust Num', 'Other'], fields);
    expect(m.mapped.map((x) => [x.source, x.key])).toEqual([
      ['custnum', 'CustNum'],
      ['Name', 'Name'],
      ['Q[2]', 'Q[2]'],
      ['Cust Num', 'CustNum'],
    ]);
    expect(m.unmatched).toEqual(['Q[3]', 'Photo', 'Other']);
  });

  it('parses JSON arrays and {records:[...]}', () => {
    expect(parseImportText('[{"a":1},{"b":2}]', 'json')).toEqual({ headers: ['a', 'b'], records: [{ a: 1 }, { b: 2 }] });
    expect(parseImportText('{"records":[{"a":1}]}', 'json').records).toEqual([{ a: 1 }]);
  });

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ddimp-'));

  it('prepares typed records from a CSV file and reports conversion problems', () => {
    const f = path.join(dir, 'c.csv');
    fs.writeFileSync(f, 'CustNum,Name,Since,Q[1],Extra\n1,A,2024-01-02,1.5,x\nabc,B,,,\n3,C,31/12/2023,,\n');
    const p = prepareImport(f, fields);
    expect(p.kind).toBe('csv');
    expect(p.records[0].values).toEqual({ CustNum: 1, Name: 'A', Since: '2024-01-02', 'Q[1]': 1.5 });
    expect(p.records[2].values).toEqual({ CustNum: 3, Name: 'C', Since: '2023-12-31', 'Q[1]': null });
    expect(p.problems).toEqual([{ record: 2, message: "CustNum: 'abc' is not an integer" }]);
    expect(p.mapping?.unmatched).toEqual(['Extra']);
  });

  it('prepares JSON records with extent arrays', () => {
    const f = path.join(dir, 'c.json');
    fs.writeFileSync(f, JSON.stringify([{ CustNum: 7, Q: [1, '2.5'] }]));
    expect(prepareImport(f, fields).records[0].values).toEqual({ CustNum: 7, Q: [1, 2.5] });
  });

  it('knows the supported file types', () => {
    expect(importKind('x.D')).toBe('d');
    expect(importKind('x.tsv')).toBe('csv');
    expect(() => importKind('x.xlsx')).toThrow(/Unsupported/);
  });
});

describe('export / import services', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ddexp-'));
  function fake(total: number) {
    const calls: { method: string; params: Record<string, unknown> }[] = [];
    let served = 0;
    const page = (n: number): QueryRow[] => Array.from({ length: n }, (_, k) => ({ r: `0x${served + k}`, i: 0, v: [served + k, `n${served + k}`, true, null, 0, 0], d: [] }));
    const req: Requester = {
      async request<T>(method: string, params: Record<string, unknown> = {}): Promise<T> {
        calls.push({ method, params });
        if (method === 'query.open') {
          if (params.where === 'false') return { queryId: 9, query: '', columns, rows: [], done: true, ms: 0 } as T;
          const n = Math.min(total, Number(params.batchSize));
          const rows = page(n);
          served += n;
          return { queryId: 1, query: '', columns, rows, done: served >= total, ms: 0 } as T;
        }
        if (method === 'query.next') {
          const n = Math.min(total - served, Number(params.batchSize));
          const rows = page(n);
          served += n;
          return { rows, done: served >= total, ms: 0 } as T;
        }
        if (method === 'query.getRows') return { rows: (params.rowids as string[]).map((r) => ({ r, i: 0, v: [1, 'x', true, null, 0, 0], d: [] })) } as T;
        if (method === 'dump.dumpData') return { records: 3 } as T;
        if (method === 'dump.saveMany') {
          const recs = params.records as { values: Record<string, unknown> }[];
          return { created: recs.length - 1, errors: [{ index: 1, message: 'dup' }], rowids: params.dryRun ? [] : ['0xa'] } as T;
        }
        if (method === 'dump.loadData') return { loaded: 4, errors: [{ line: 5, message: 'bad' }] } as T;
        return {} as T;
      },
    };
    return { req, calls };
  }

  it('streams all batches of a query to CSV', async () => {
    const { req, calls } = fake(25);
    const file = path.join(dir, 'a.csv');
    const progress: number[] = [];
    const r = await exportData(req, { db: 's2k', table: 'Customer' }, 'csv', file, { batchSize: 10, onProgress: (n) => progress.push(n) });
    expect(r.records).toBe(25);
    expect(fs.readFileSync(file, 'utf8').trim().split('\r\n')).toHaveLength(26);
    expect(progress).toEqual([10, 20, 25]);
    expect(calls.filter((c) => c.method === 'query.next')).toHaveLength(2);
  });

  it('stops at maxRows and closes the cursor', async () => {
    const { req, calls } = fake(100);
    const r = await exportData(req, { db: 's2k', table: 'Customer' }, 'json', path.join(dir, 'b.json'), { batchSize: 10, maxRows: 15 });
    expect(r).toMatchObject({ records: 15, truncated: true });
    expect(JSON.parse(fs.readFileSync(path.join(dir, 'b.json'), 'utf8'))).toHaveLength(15);
    expect(calls.some((c) => c.method === 'query.close')).toBe(true);
  });

  it('exports selected rowids and .d dumps through the backend', async () => {
    const { req, calls } = fake(0);
    const r = await exportData(req, { db: 's2k', table: 'Customer' }, 'xlsx', path.join(dir, 'c.xlsx'), { rowids: ['0x1', '0x2'] });
    expect(r.records).toBe(2);
    expect(calls.find((c) => c.method === 'query.getRows')?.params.rowids).toEqual(['0x1', '0x2']);
    const d = await exportData(req, { db: 's2k', table: 'Customer', where: 'x = 1' }, 'd', path.join(dir, 'c.d'), {});
    expect(d.records).toBe(3);
    expect(calls.find((c) => c.method === 'dump.dumpData')?.params).toMatchObject({ where: 'x = 1', file: path.join(dir, 'c.d') });
  });

  it('imports CSV in chunks and maps backend errors to record numbers', async () => {
    const { req } = fake(0);
    const f = path.join(dir, 'imp.csv');
    fs.writeFileSync(f, 'CustNum,Name\n1,a\nx,b\n3,c\n4,d\n');
    const fields = [
      { name: 'CustNum', type: 'integer', extent: 0, label: '' },
      { name: 'Name', type: 'character', extent: 0, label: '' },
    ] as FieldInfo[];
    const prepared = prepareImport(f, fields);
    const r = await importData(req, 's2k', 'Customer', f, prepared, { dryRun: false, disableTriggers: false, chunkSize: 2 });
    // record 2 fails conversion; chunk 1 = [1] , chunk 2 = [3, 4] → backend reports index 1 of each chunk
    expect(r.problems).toEqual([
      { record: 1, message: 'dup' },
      { record: 2, message: "CustNum: 'x' is not an integer" },
      { record: 3, message: 'dup' },
    ]);
    expect(r.loaded).toBe(1);
    expect(importReportMarkdown('s2k', 'Customer', r).replace(f, '<file>')).toMatchSnapshot();
  });

  it('loads .d files through the backend', async () => {
    const { req } = fake(0);
    const r = await importData(req, 's2k', 'Customer', 'x.d', { kind: 'd', records: [], problems: [] }, { dryRun: true, disableTriggers: true });
    expect(r).toMatchObject({ loaded: 4, records: 5, problems: [{ record: 5, message: 'bad' }], dryRun: true });
  });
});
