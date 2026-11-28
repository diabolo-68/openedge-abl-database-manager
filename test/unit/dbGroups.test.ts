import * as os from 'node:os';
import { describe, expect, it } from 'vitest';
import { DbMember, databaseKey, groupDatabases, projectList } from '../../src/schema/dbGroups';

describe('database identity', () => {
  it('identifies local databases by their absolute path (Windows: case-insensitive)', () => {
    expect(databaseKey('-db db/fw -1', 'C:\\work\\projA', 'win32')).toBe('file:c:\\work\\proja\\db\\fw');
    expect(databaseKey('-db ..\\projA\\db\\FW.db -1', 'C:\\work\\projB', 'win32')).toBe('file:c:\\work\\proja\\db\\fw');
    expect(databaseKey('-db "C:/data/osiv" -RO', 'D:\\x', 'win32')).toBe('file:c:\\data\\osiv');
    expect(databaseKey('-db ./db/fw', '/home/u/a', 'linux')).toBe('file:/home/u/a/db/fw');
    expect(databaseKey('-db ./db/fw', '/home/u/A', 'linux')).not.toBe(databaseKey('-db ./db/fw', '/home/u/a', 'linux'));
  });

  it('identifies client-server databases by host and port, unifying the local host names', () => {
    expect(databaseKey('-db fw -H DBHOST -S 20000', '/a')).toBe('tcp:dbhost:20000');
    expect(databaseKey('-db fwdb -ld x -H dbhost -S 20000 -N TCP', '/b')).toBe('tcp:dbhost:20000');
    expect(databaseKey('-db fw -H localhost -S 5000', '/a')).toBe(databaseKey('-db fw -H 127.0.0.1 -S 5000', '/b'));
    expect(databaseKey('-db fw -H localhost -S 5000', '/a')).toBe(databaseKey(`-db fw -H ${os.hostname()} -S 5000`, '/b'));
    expect(databaseKey('-db fw -H a -S 1', '/x')).not.toBe(databaseKey('-db fw -H a -S 2', '/x'));
  });

  it('does not identify connections it cannot compare', () => {
    expect(databaseKey('-pf conn.pf', '/a')).toBeUndefined();
    expect(databaseKey('-db fw -H host', '/a')).toBeUndefined();
  });
});

describe('grouping databases of several projects', () => {
  const m = (project: string, name: string, connect: string, rootDir: string, extra: Partial<DbMember<string>> = {}): DbMember<string> => ({
    session: project,
    project,
    profile: 'default',
    rootDir,
    name,
    connect,
    connected: false,
    ready: false,
    ...extra,
  });

  it('shows a shared database once, sorted by name, with every project using it', () => {
    const groups = groupDatabases([
      m('OSIV3G', 'Osiv', '-db osiv -H dbhost -S 20001', '/p/osiv3g'),
      m('devops', 'FrameworkDB', '-db fw -H dbhost -S 20000', '/p/devops'),
      m('OSIV3G', 'FrameworkDB', '-db fw -H dbhost -S 20000', '/p/osiv3g'),
      m('Akioma', 'FrameworkDB', '-db fw -H dbhost -S 20000', '/p/akioma'),
      m('devops', 'Osiv', '-db osiv -H dbhost -S 20001', '/p/devops'),
      m('unittests', 'Agl', '-db db/agl -1', '/p/unittests'),
    ]);
    expect(groups.map((g) => g.name)).toEqual(['Agl', 'FrameworkDB', 'Osiv']);
    expect(groups[1].members.map((x) => x.project)).toEqual(['Akioma', 'devops', 'OSIV3G']);
    expect(projectList(groups[1].members)).toBe('Akioma, devops, OSIV3G');
  });

  it('browses through a project whose database is connected, then one whose backend runs', () => {
    const shared = '-db fw -H h -S 1';
    expect(groupDatabases([m('a', 'fw', shared, '/a'), m('b', 'fw', shared, '/b', { ready: true }), m('c', 'fw', shared, '/c', { ready: true, connected: true })])[0].primary.project).toBe('c');
    expect(groupDatabases([m('a', 'fw', shared, '/a'), m('b', 'fw', shared, '/b', { ready: true })])[0].primary.project).toBe('b');
    expect(groupDatabases([m('b', 'fw', shared, '/b'), m('a', 'fw', shared, '/a')])[0].primary.project).toBe('a');
  });

  it('uses the most common logical name and keeps the others as aliases', () => {
    const shared = '-db fw -H h -S 1';
    const [g] = groupDatabases([m('a', 'FrameworkDB', shared, '/a'), m('b', 'fwdb', shared, '/b'), m('c', 'FrameworkDB', shared, '/c')]);
    expect(g.name).toBe('FrameworkDB');
    expect(g.aliases).toEqual(['fwdb']);
  });

  it('keeps databases with the same name but different locations apart', () => {
    const groups = groupDatabases([m('a', 'fw', '-db db/fw -1', '/a'), m('b', 'fw', '-db db/fw -1', '/b'), m('c', 'fw', '-pf x.pf', '/c'), m('d', 'fw', '-pf x.pf', '/d')]);
    expect(groups).toHaveLength(4);
  });

  it('shows non-default profiles in the project list', () => {
    expect(projectList([{ project: 'a', profile: 'default' }, { project: 'b', profile: 'test' }])).toBe('a, b (test)');
  });
});
