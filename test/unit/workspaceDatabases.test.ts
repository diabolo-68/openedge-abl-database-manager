import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import { activeProfile } from '../../src/config/projectConfig';
import {
  maskPassword,
  needsCredentials,
  parseWorkspaceDatabases,
  quickConnectionSources,
  syntheticProject,
  withCredentials,
  workspaceDatabaseSources,
  workspaceDbConnect,
} from '../../src/config/workspaceDatabases';
import { databaseKey } from '../../src/schema/dbGroups';

const root = path.resolve('/ws');
const FILE = JSON.stringify({
  databases: [
    { name: 'FrameworkDB', path: 'db/fw', server: 'localhost', port: '20000', dlc: '12.8', parameters: '-B 1000' },
    { name: 'Agl', path: 'db/agl', server: '', port: '', dlc: '12.8' },
    { name: 'Old', path: '../legacy/old', dlc: '11.7' },
    { name: 'broken' },
  ],
  profiles: [],
});

describe("Project Manager's workspace databases", () => {
  it('reads the databases of the file (JSONC tolerant, invalid entries skipped)', () => {
    const dbs = parseWorkspaceDatabases(FILE);
    expect(dbs.map((d) => d.name)).toEqual(['FrameworkDB', 'Agl', 'Old']);
    expect(dbs[0]).toMatchObject({ server: 'localhost', port: '20000', dlc: '12.8' });
    expect(dbs[1].server).toBeUndefined();
    expect(parseWorkspaceDatabases('{ not json')).toEqual([]);
    expect(parseWorkspaceDatabases('{"databases": 3}')).toEqual([]);
  });

  it('builds the same connect string as the Project Manager', () => {
    const [fw, agl] = parseWorkspaceDatabases(FILE);
    expect(workspaceDbConnect(fw, root)).toBe(`-db ${path.resolve(root, 'db/fw')} -H localhost -S 20000`);
    expect(workspaceDbConnect(agl, root)).toBe(`-db ${path.resolve(root, 'db/agl')}`);
    expect(workspaceDbConnect({ name: 'x', path: 'my dbs/x' }, root)).toBe(`-db "${path.resolve(root, 'my dbs/x')}"`);
  });

  it('keeps only the databases no project uses, one source per runtime', () => {
    const dbs = parseWorkspaceDatabases(FILE);
    const used = new Set([databaseKey(`-db ${path.resolve(root, 'db/agl')}`, root)!]);
    const sources = workspaceDatabaseSources(dbs, root, path.join(root, '.vscode', 'openedge-workspace-databases.json'), used);
    expect(sources.map((s) => [s.label, s.oeversion, s.connections.map((c) => c.name)])).toEqual([
      ['Workspace databases (12.8)', '12.8', ['FrameworkDB']],
      ['Workspace databases (11.7)', '11.7', ['Old']],
    ]);
    const single = workspaceDatabaseSources(dbs.slice(0, 1), root, 'f', new Set());
    expect(single[0].label).toBe('Workspace databases');
  });

  it('turns a source into a project with one default profile', () => {
    const [src] = workspaceDatabaseSources(parseWorkspaceDatabases(FILE).slice(0, 2), root, 'f', new Set());
    const p = syntheticProject(src);
    expect(p.name).toBe('Workspace databases');
    expect(p.rootDir).toBe(root);
    expect(activeProfile(p)).toMatchObject({ oeversion: '12.8', procedures: [] });
    expect(activeProfile(p).dbConnections.map((c) => c.name)).toEqual(['FrameworkDB', 'Agl']);
  });
});

describe('quick connections', () => {
  it('become a synthetic project, skipping the databases of the projects', () => {
    const used = new Set([databaseKey('-db C:/db/s2k -1', root)!]);
    const s = quickConnectionSources(
      [
        { name: 'sports', connect: '-db C:/db/sports -1' },
        { name: 's2k', connect: '-db C:/db/s2k -1' },
        { name: '', connect: '-db x' },
      ],
      root,
      used,
    );
    expect(s).toHaveLength(1);
    expect(s[0]).toMatchObject({ label: 'Quick connections', oeversion: undefined });
    expect(s[0].connections.map((c) => c.name)).toEqual(['sports']);
  });
});

describe('credentials', () => {
  it('adds -U / -P to the connect string, replacing existing ones', () => {
    expect(withCredentials('-db x -H h -S 1', 'bob', 's3cret')).toBe('-db x -H h -S 1 -U bob -P s3cret');
    expect(withCredentials('-db x -U old -P "old pw" -1', 'bob', 'two words')).toBe('-db x -1 -U bob -P "two words"');
    expect(withCredentials('-db x', 'bob', '')).toBe('-db x -U bob -P ""');
  });

  it('masks passwords', () => {
    expect(maskPassword('-db x -U bob -P s3cret -1')).toBe('-db x -U bob -P **** -1');
    expect(maskPassword('-db x -P "a b"')).toBe('-db x -P ****');
  });

  it('recognises the connection errors that need credentials', () => {
    expect(needsCredentials('** Userid/Password is incorrect. (710)')).toBe(true);
    expect(needsCredentials('** The database is in use in single-user mode. (263)')).toBe(false);
    expect(needsCredentials(undefined)).toBe(false);
  });
});
