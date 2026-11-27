import { describe, expect, it } from 'vitest';
import {
  FilterError,
  ablLiteral,
  ablQuote,
  combineWhere,
  filterCondition,
  fixQuotes,
  normalizeWhere,
  parseDate,
  splitUserQuery,
  toggleSort,
} from '../../src/query/queryBuilder';

const ch = (value: string) => ({ field: 'Name', type: 'character', value });
const int = (value: string) => ({ field: 'CustNum', type: 'integer', value });

describe('ABL literals', () => {
  it('quotes strings with doubled quotes and escaped tildes', () => {
    expect(ablQuote('a"b~c')).toBe('"a""b~~c"');
  });

  it('converts numbers, logicals and dates', () => {
    expect(ablLiteral({ field: 'x', type: 'decimal' }, '1,5')).toBe('1.5');
    expect(() => ablLiteral({ field: 'x', type: 'integer' }, '1.5')).toThrow(FilterError);
    expect(() => ablLiteral({ field: 'x', type: 'integer' }, 'abc')).toThrow(/not a number/);
    expect(ablLiteral({ field: 'x', type: 'logical' }, 'Yes')).toBe('true');
    expect(ablLiteral({ field: 'x', type: 'logical' }, 'no')).toBe('false');
    expect(ablLiteral({ field: 'x', type: 'date' }, '2024-02-29')).toBe('date(2,29,2024)');
    expect(ablLiteral({ field: 'x', type: 'date' }, '31/12/2023')).toBe('date(12,31,2023)');
    expect(ablLiteral({ field: 'x', type: 'date' }, '12/31/2023', 'mdy')).toBe('date(12,31,2023)');
    expect(ablLiteral({ field: 'x', type: 'datetime' }, '2024-01-02')).toBe('datetime(date(1,2,2024), 0)');
    expect(() => ablLiteral({ field: 'x', type: 'date' }, '2023-02-30')).toThrow(/not a date/);
    expect(ablLiteral({ field: 'x', type: 'integer' }, '?')).toBe('?');
  });

  it('parses dates', () => {
    expect(parseDate('5.3.24')).toEqual({ y: 2024, m: 3, d: 5 });
    expect(parseDate('nope')).toBeUndefined();
  });
});

describe('column filters (DataDigger syntax)', () => {
  it('uses BEGINS for character values and = for others', () => {
    expect(filterCondition(ch('abc'))).toBe('Name begins "abc"');
    expect(filterCondition(int('3000'))).toBe('CustNum = 3000');
  });

  it('uses MATCHES for wildcards', () => {
    expect(filterCondition(ch('*ab*'))).toBe('Name matches "*ab*"');
  });

  it('accepts operators', () => {
    expect(filterCondition(int('>= 10'))).toBe('CustNum >= 10');
    expect(filterCondition(int('!=5'))).toBe('CustNum <> 5');
    expect(filterCondition(ch('<>'))).toBe('Name <> ""');
    expect(filterCondition(ch('= Smith'))).toBe('Name = "Smith"');
    expect(filterCondition(ch('>m'))).toBe('Name > "m"');
    expect(filterCondition(ch('contains word'))).toBe('Name contains "word"');
  });

  it('supports negation, unknown and ranges', () => {
    expect(filterCondition(ch('!abc'))).toBe('not (Name begins "abc")');
    expect(filterCondition(int('!5'))).toBe('CustNum <> 5');
    expect(filterCondition(int('?'))).toBe('CustNum = ?');
    expect(filterCondition(int('!?'))).toBe('CustNum <> ?');
    expect(filterCondition(int('10..20'))).toBe('CustNum >= 10 and CustNum <= 20');
    expect(filterCondition({ field: 'D', type: 'date', value: '2024-01-01..2024-12-31' })).toBe('D >= date(1,1,2024) and D <= date(12,31,2024)');
  });

  it('references extent elements', () => {
    expect(filterCondition({ field: 'MonthQuota', index: 3, type: 'integer', value: '>0' })).toBe('MonthQuota[3] > 0');
  });

  it('keeps quoted character values literally', () => {
    expect(filterCondition(ch('"a*b"'))).toBe('Name matches "a*b"');
    expect(filterCondition(ch('= "x y"'))).toBe('Name = "x y"');
  });

  it('ignores empty filters', () => {
    expect(filterCondition(ch('  '))).toBeUndefined();
    expect(filterCondition(ch('!'))).toBeUndefined();
  });
});

describe('combining the query', () => {
  it('ANDs the user where with the filters', () => {
    expect(combineWhere('country = "USA"', [ch('a'), int('>1')])).toBe('(country = "USA") and (Name begins "a") and (CustNum > 1)');
    expect(combineWhere('', [ch('a')])).toBe('Name begins "a"');
    expect(combineWhere('WHERE x = 1', [])).toBe('x = 1');
    expect(combineWhere(undefined, [])).toBe('');
  });

  it('completes a missing closing quote', () => {
    expect(fixQuotes('name = "abc')).toBe('name = "abc"');
    expect(fixQuotes('name = "a""b"')).toBe('name = "a""b"');
    expect(fixQuotes('name = "a~"b"')).toBe('name = "a~"b"');
    expect(normalizeWhere(' where  x = "y')).toBe('x = "y"');
  });

  it('splits USE-INDEX and BY typed by the user (outside quotes)', () => {
    expect(splitUserQuery('custnum > 1 use-index Name by name descending')).toEqual({ where: 'custnum > 1', useIndex: 'Name', by: 'name descending' });
    expect(splitUserQuery('name = "by the sea"')).toEqual({ where: 'name = "by the sea"' });
    expect(splitUserQuery('by name')).toEqual({ where: '', by: 'name' });
    expect(splitUserQuery('use-index CustNum')).toEqual({ where: '', useIndex: 'CustNum' });
  });
});

describe('sort toggling', () => {
  it('cycles none → asc → desc → none', () => {
    let s = toggleSort([], 'Name', false);
    expect(s).toEqual([{ field: 'Name', desc: false }]);
    s = toggleSort(s, 'Name', false);
    expect(s).toEqual([{ field: 'Name', desc: true }]);
    s = toggleSort(s, 'Name', false);
    expect(s).toEqual([]);
  });

  it('replaces the sort without shift and adds with shift', () => {
    let s = toggleSort([], 'A', false);
    s = toggleSort(s, 'B', true);
    expect(s).toEqual([
      { field: 'A', desc: false },
      { field: 'B', desc: false },
    ]);
    s = toggleSort(s, 'A', true);
    expect(s).toEqual([
      { field: 'A', desc: true },
      { field: 'B', desc: false },
    ]);
    expect(toggleSort(s, 'C', false)).toEqual([{ field: 'C', desc: false }]);
  });
});
