import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import { createTestDb, findDlc, progresExe, repoRoot, workDir } from '../support/oe';

const dlc = findDlc();

describe.skipIf(!dlc)('ABLUnit tests of the backend (test/abl/unit)', () => {
  it('pass', () => {
    const out = path.join(workDir, 'ablunit');
    fs.rmSync(out, { recursive: true, force: true });
    fs.mkdirSync(out, { recursive: true });
    const tests = path.join(repoRoot, 'test', 'abl', 'unit');
    // a database for the tests that need one (MonitorTest.p reads its VSTs)
    const db = createTestDb(dlc!, path.join(workDir, 'ablunit-db'), 'mon');
    execFileSync(progresExe(dlc!), ['-b', '-p', path.join(repoRoot, 'test', 'abl', 'runAblUnit.p'), '-param', `${tests} -outputLocation ${out}`, '-cpinternal', 'utf-8'], {
      env: { ...process.env, DLC: dlc, DD_TEST_DB: db },
      encoding: 'utf8',
    });
    const xml = fs.readFileSync(path.join(out, 'results.xml'), 'utf8');
    const head = /<testsuites errors="(\d+)" failures="(\d+)" name="ABLUnit" tests="(\d+)"/.exec(xml);
    expect(head, xml.slice(0, 500)).not.toBeNull();
    const failures = [...xml.matchAll(/<testcase name="([^"]+)"[^>]*>\s*<(failure|error) message="([^"]*)"/g)].map((m) => `${m[1]}: ${m[3]}`);
    expect(failures).toEqual([]);
    expect(Number(head![1]) + Number(head![2])).toBe(0);
    expect(Number(head![3])).toBeGreaterThanOrEqual(9);
  });
});
