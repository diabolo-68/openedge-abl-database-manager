import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  ConfigError,
  activeProfile,
  buildProject,
  loadProject,
  logicalNameFromConnect,
  normalizeDbConnections,
  parseProjectText,
  resolveDlc,
  resolvePropath,
} from '../../src/config/projectConfig';

const SAMPLE = `{
  // comment allowed (JSONC)
  "name": "MyProject",
  "oeversion": "12.8",
  "graphicalMode": true,
  "charset": "utf-8",
  "extraParameters": "-s 1000",
  "buildPath": [
    { "type": "source", "path": "src/procedures" },
    { "type": "propath", "path": "\${DLC}/tty/netlib/OpenEdge.net.pl" },
  ],
  "dbConnections": [
    { "name": "sp2k", "connect": "-db db/sp2k -RO", "schemaFile": "dump/sp2k.df", "aliases": ["foo", "bar"] },
    { "name": "other", "connect": "-db other -H localhost -S 5000" }
  ],
  "procedures": [ { "name": "init.p", "mode": "init" }, { "name": "x.p" } ],
  "profiles": [
    { "name": "V11", "inherits": "default", "value": { "oeversion": "11.7", "dbConnections": "-db db/sp2kv11 -RO" } },
    { "name": "GUI", "value": { "oeversion": "12.2", "graphicalMode": true } },
    { "name": "child", "inherits": "V11", "value": { "extraParameters": "-debugalert" } }
  ]
}`;

const file = path.join(path.sep, 'work', 'proj', 'openedge-project.json');

describe('openedge-project.json parsing', () => {
  const project = buildProject(parseProjectText(SAMPLE, file), file, 'default');

  it('reads the default profile', () => {
    const p = activeProfile(project);
    expect(project.name).toBe('MyProject');
    expect(project.rootDir).toBe(path.dirname(file));
    expect(project.charset).toBe('utf-8');
    expect(p.oeversion).toBe('12.8');
    expect(p.extraParameters).toBe('-s 1000');
    expect(p.dbConnections).toHaveLength(2);
    expect(p.dbConnections[0]).toEqual({
      name: 'sp2k',
      connect: '-db db/sp2k -RO',
      schemaFile: 'dump/sp2k.df',
      aliases: ['foo', 'bar'],
      readOnly: true,
    });
    expect(p.dbConnections[1].readOnly).toBe(false);
    expect(p.dbConnections[1].aliases).toEqual([]);
    expect(p.procedures).toEqual([
      { name: 'init.p', mode: 'init' },
      { name: 'x.p', mode: 'once' },
    ]);
  });

  it('inherits empty values from the parent profile (ABL extension semantics)', () => {
    const v11 = project.profiles.get('V11')!;
    expect(v11.oeversion).toBe('11.7');
    expect(v11.extraParameters).toBe('-s 1000');
    expect(v11.buildPath).toEqual(['src/procedures', '${DLC}/tty/netlib/OpenEdge.net.pl']);
    expect(v11.dbConnections).toEqual([{ name: 'sp2kv11', connect: '-db db/sp2kv11 -RO', aliases: [], readOnly: true }]);
    const child = project.profiles.get('child')!;
    expect(child.oeversion).toBe('11.7');
    expect(child.extraParameters).toBe('-debugalert');
    expect(child.dbConnections[0].name).toBe('sp2kv11');
  });

  it('does not inherit without "inherits"', () => {
    const gui = project.profiles.get('GUI')!;
    expect(gui.dbConnections).toEqual([]);
    expect(gui.extraParameters).toBe('');
    expect(gui.buildPath).toEqual(['.']);
  });

  it('resolves the propath with ${DLC} and the project root', () => {
    const pp = resolvePropath(project, activeProfile(project), '/usr/dlc');
    expect(pp[0]).toBe(path.resolve(path.dirname(file), 'src/procedures'));
    expect(pp[1].replace(/\\/g, '/')).toMatch(/\/usr\/dlc\/tty\/netlib\/OpenEdge\.net\.pl$/);
  });

  it('reports JSON errors as ConfigError', () => {
    expect(() => parseProjectText('{ "name": ', file)).toThrow(ConfigError);
    expect(() => parseProjectText('[]', file)).toThrow(/not a JSON object/);
  });
});

describe('active profile (.vscode/profile.json)', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ddcfg-'));
  const cfg = path.join(dir, 'openedge-project.json');
  fs.writeFileSync(cfg, SAMPLE);

  it('defaults to "default"', () => {
    expect(loadProject(cfg).activeProfile).toBe('default');
  });

  it('uses the profile from .vscode/profile.json', () => {
    fs.mkdirSync(path.join(dir, '.vscode'), { recursive: true });
    fs.writeFileSync(path.join(dir, '.vscode', 'profile.json'), JSON.stringify({ profile: 'V11' }));
    const p = loadProject(cfg);
    expect(p.activeProfile).toBe('V11');
    expect(activeProfile(p).oeversion).toBe('11.7');
  });

  it('falls back to default for an unknown profile', () => {
    fs.writeFileSync(path.join(dir, '.vscode', 'profile.json'), JSON.stringify({ profile: 'nope' }));
    expect(loadProject(cfg).activeProfile).toBe('default');
  });

  it('throws ConfigError for a missing file', () => {
    expect(() => loadProject(path.join(dir, 'missing.json'))).toThrow(ConfigError);
  });
});

describe('connect strings', () => {
  it('finds the logical name', () => {
    expect(logicalNameFromConnect('-db C:\\db\\sports2020.db -1')).toBe('sports2020');
    expect(logicalNameFromConnect('-db db/s2k -ld sports -1')).toBe('sports');
    expect(logicalNameFromConnect('-db "/my db/x" -H h -S 1')).toBe('x');
    expect(logicalNameFromConnect('-pf x.pf')).toBeUndefined();
  });

  it('splits a string dbConnections value on -db', () => {
    const c = normalizeDbConnections('-db a -1 -db b -ld bee -RO')!;
    expect(c.map((x) => x.name)).toEqual(['a', 'bee']);
    expect(c[1].readOnly).toBe(true);
  });

  it('ignores invalid entries', () => {
    expect(normalizeDbConnections([{ name: 'x' }, null, 'y', { connect: '-db z' }])).toEqual([
      { name: 'z', connect: '-db z', aliases: [], readOnly: false, schemaFile: undefined },
    ]);
  });
});

describe('runtime resolution (abl.configuration.runtimes)', () => {
  const runtimes = [
    { name: '12.2', path: '/dlc122' },
    { name: '12.8', path: '/dlc128', default: true },
  ];
  it('uses the runtime matching oeversion', () => expect(resolveDlc('12.2', runtimes, undefined, undefined)).toBe('/dlc122'));
  it('falls back to the default flag', () => expect(resolveDlc('13.0', runtimes, undefined, undefined)).toBe('/dlc128'));
  it('prefers abl.configuration.defaultRuntime', () => expect(resolveDlc('13.0', runtimes, '12.2', undefined)).toBe('/dlc122'));
  it('falls back to $DLC', () => expect(resolveDlc('13.0', [], undefined, '/env/dlc')).toBe('/env/dlc'));
  it('returns undefined when nothing is configured', () => expect(resolveDlc(undefined, undefined, undefined, '')).toBeUndefined());
});
