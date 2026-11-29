import { describe, expect, it } from 'vitest';
import { completionContext, identifierAt, resolveQualifier, sqlName, tablesInStatement, unquote } from '../../src/sql/sqlCompletion';

describe('SQL names', () => {
  it('quotes names only when they need it', () => {
    expect(sqlName('CustNum')).toBe('CustNum');
    expect(sqlName('Cust-Num')).toBe('"Cust-Num"');
    expect(sqlName('Order')).toBe('"Order"');
    expect(sqlName('_File')).toBe('"_File"');
    expect(sqlName('a"b')).toBe('"a""b"');
    expect(unquote('"Cust-Num"')).toBe('Cust-Num');
    expect(unquote('"a""b"')).toBe('a"b');
  });
});

describe('tables of a statement', () => {
  it('reads FROM lists, joins and aliases', () => {
    expect(tablesInStatement('SELECT * FROM PUB."Customer" c, "Order" AS o JOIN PUB.Item i ON i.x = o.y WHERE 1 = 1')).toEqual([
      { table: 'Customer', alias: 'c' },
      { table: 'Order', alias: 'o' },
      { table: 'Item', alias: 'i' },
    ]);
    expect(tablesInStatement('UPDATE PUB."Cust-Tab" SET a = 1')).toEqual([{ table: 'Cust-Tab', alias: undefined }]);
    expect(tablesInStatement('select * from Customer where x = 1')).toEqual([{ table: 'Customer', alias: undefined }]);
    expect(tablesInStatement('-- from Comment\nINSERT INTO PUB.Item (a) VALUES (1)')).toEqual([{ table: 'Item', alias: undefined }]);
  });

  it('resolves aliases', () => {
    const t = tablesInStatement('SELECT * FROM PUB."Customer" c');
    expect(resolveQualifier('C', t)).toBe('Customer');
    expect(resolveQualifier('customer', t)).toBe('Customer');
    expect(resolveQualifier('Other', t)).toBe('Other');
  });
});

describe('completion context', () => {
  it('offers tables after FROM, JOIN, UPDATE, INTO, PUB. and in a FROM list', () => {
    for (const before of ['SELECT * FROM ', 'SELECT * FROM Cu', 'select * from PUB.', 'SELECT * FROM PUB."Cu', 'SELECT * FROM a x, ', 'UPDATE ', 'INSERT INTO ', 'SELECT * FROM a JOIN '])
      expect(completionContext(before), before).toEqual({ kind: 'table' });
  });

  it('offers the columns of a table or alias after a dot', () => {
    expect(completionContext('SELECT c.')).toEqual({ kind: 'column', qualifier: 'c' });
    expect(completionContext('SELECT "Customer".Na')).toEqual({ kind: 'column', qualifier: 'Customer' });
  });

  it('offers everything elsewhere, nothing special in strings', () => {
    for (const before of ['SELECT ', 'SELECT * FROM a WHERE ', 'SELECT * FROM a x WHERE x', "SELECT * FROM a WHERE b = 'FROM ", 'SELECT * FROM Customer c '])
      expect(completionContext(before), before).toEqual({ kind: 'any' });
  });
});

describe('identifier under the cursor', () => {
  it('finds quoted and qualified names', () => {
    const line = 'SELECT c."Cust-Num", Name FROM PUB."Customer" c';
    expect(identifierAt(line, line.indexOf('Cust-Num'))).toEqual({ name: 'Cust-Num', qualifier: 'c' });
    expect(identifierAt(line, line.indexOf('Name'))).toEqual({ name: 'Name', qualifier: undefined });
    expect(identifierAt(line, line.indexOf('Customer'))).toEqual({ name: 'Customer', qualifier: 'PUB' });
    expect(identifierAt(line, line.indexOf('PUB'))).toEqual({ name: 'PUB' });
  });
});
