import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, findDlc, progresExe, repoRoot, workDir } from '../support/oe';

const dlc = findDlc();
const work = path.join(workDir, 'integration-ddtool');

/** Runs abl/ddTool.p in its report mode (instead of starting the tool) and returns the report lines */
function runTool(config: Record<string, unknown>): string[] {
  const param = path.join(work, `cfg-${Math.random().toString(36).slice(2)}.json`);
  const result = path.join(work, 'result.txt');
  fs.rmSync(result, { force: true });
  fs.writeFileSync(param, JSON.stringify({ ...config, result }));
  execFileSync(progresExe(dlc!), ['-b', '-p', path.join(repoRoot, 'abl', 'ddTool.p'), '-param', param, '-cpinternal', 'utf-8'], {
    cwd: work,
    env: { ...process.env, DLC: dlc },
  });
  expect(fs.existsSync(param), 'the parameter file is deleted after reading').toBe(false);
  return fs.readFileSync(result, 'utf8').trim().split(/\r?\n/);
}

describe.skipIf(!dlc)('ddTool.p: starting the OpenEdge tools with the project connections', () => {
  beforeAll(() => {
    createTestDb(dlc!, path.join(work, 'db'), 's2k');
    createTestDb(dlc!, path.join(work, 'db'), 'other');
  });

  it('connects the databases, creates the aliases and points DICTDB at the chosen database', () => {
    const lines = runTool({
      tool: '_dict.p',
      dictdb: 'other',
      databases: [
        { name: 's2k', connect: '-db db/s2k -1', aliases: ['sports'] },
        { name: 'other', connect: '-db db/other -1 -RO' },
      ],
    });
    expect(lines).toContain('tool=_dict.p');
    expect(lines).toContain('dictdb=other');
    expect(lines.some((l) => /^db=s2k\s*$/.test(l))).toBe(true);
    expect(lines.some((l) => /^db=other .*READ-ONLY/.test(l))).toBe(true);
    expect(lines).toContain('errors=');
  });

  it('reports databases it cannot connect', () => {
    const lines = runTool({ tool: '_admin.p', dictdb: 's2k', databases: [{ name: 'nodb', connect: '-db db/nodb -1' }, { name: 's2k', connect: '-db db/s2k -1' }] });
    expect(lines).toContain('dictdb=s2k');
    expect(lines.find((l) => l.startsWith('errors='))).toMatch(/^errors=nodb: /);
  });

  it('uses the project propath and runs the startup procedures', () => {
    const src = path.join(work, 'src');
    fs.mkdirSync(src, { recursive: true });
    fs.writeFileSync(path.join(src, 'startup.p'), 'create alias "fromstartup" for database s2k.\n');
    const lines = runTool({
      dictdb: 'fromstartup',
      propath: [src],
      databases: [{ name: 's2k', connect: '-db db/s2k -1' }],
      procedures: [{ name: 'startup.p', mode: 'once' }],
    });
    // DICTDB points at the database behind the alias created by the startup procedure
    expect(lines).toContain('dictdb=s2k');
  });

  it('reports an alias that cannot be created instead of ignoring it', () => {
    const lines = runTool({
      tool: '_dict.p',
      dictdb: 's2k',
      databases: [
        { name: 's2k', connect: '-db db/s2k -1' },
        // an alias with the logical name of another connected database
        { name: 'other', connect: '-db db/other -1', aliases: ['s2k'] },
      ],
    });
    expect(lines.find((l) => l.startsWith('errors='))).toMatch(/alias s2k: /);
  });

  it('deletes the parameter file (it holds passwords) even when it cannot be read', () => {
    const param = path.join(work, 'broken.json');
    fs.writeFileSync(param, '{ "databases": [ { "name": "s2k", "connect": "-db db/s2k -U dd -P s3cret" ');
    try {
      execFileSync(progresExe(dlc!), ['-b', '-p', path.join(repoRoot, 'abl', 'ddTool.p'), '-param', param, '-cpinternal', 'utf-8'], {
        cwd: work,
        env: { ...process.env, DLC: dlc },
        stdio: 'ignore',
        timeout: 60_000,
      });
    } catch {
      /* the launcher reports the parse error and stops */
    }
    expect(fs.existsSync(param)).toBe(false);
  });
});
