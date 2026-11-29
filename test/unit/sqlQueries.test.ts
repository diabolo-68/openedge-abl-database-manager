import { describe, expect, it } from 'vitest';
import { oneLine, queryFileName, queryFromHistory, safeName, shortTime, uniqueName } from '../../src/sql/queryFiles';

describe('SQL query files', () => {
  it('makes names safe on Windows and Unix', () => {
    expect(safeName('  Orders: late / open?  ')).toBe('Orders- late - open-');
    expect(safeName('report.')).toBe('report');
    expect(safeName('..')).toBeUndefined();
    expect(safeName('   ')).toBeUndefined();
    expect(safeName('CON')).toBeUndefined();
    expect(safeName('con.sql')).toBeUndefined();
    expect(safeName('console')).toBe('console');
    expect(queryFileName('Top customers')).toBe('Top customers.sql');
    expect(queryFileName('x.SQL')).toBe('x.sql');
    expect(queryFileName('')).toBeUndefined();
  });

  it('finds a free name (case-insensitive)', () => {
    expect(uniqueName('q', ['a.sql'], '.sql')).toBe('q.sql');
    expect(uniqueName('q', ['Q.sql', 'q (2).sql'], '.sql')).toBe('q (3).sql');
  });

  it('saves a statement of the history bound to its database', () => {
    expect(queryFromHistory({ sql: 'SELECT 1 FROM PUB."Item"', db: 's2k', project: 'app' }, false)).toBe('-- @db s2k\nSELECT 1 FROM PUB."Item";\n');
    expect(queryFromHistory({ sql: '-- @db old\nSELECT 1;', db: 's2k', project: 'app' }, true)).toBe('-- @db app/s2k\nSELECT 1;\n');
  });

  it('labels statements and times', () => {
    expect(oneLine('-- c\nSELECT  *\n FROM x')).toBe('SELECT * FROM x');
    expect(oneLine('a'.repeat(10), 5)).toBe('aaaa…');
    expect(shortTime('2026-11-29T10:05:00')).toBe('2026-11-29 10:05');
    expect(shortTime('nope')).toBe('nope');
  });
});
