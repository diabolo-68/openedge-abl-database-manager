import { execFileSync } from 'node:child_process';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import { findDlc, progresExe, repoRoot } from '../support/oe';

const dlc = findDlc();

describe.skipIf(!dlc)('ABL sources', () => {
  it('every backend procedure compiles without a database connected', () => {
    const out = execFileSync(progresExe(dlc!), ['-b', '-p', path.join(repoRoot, 'test', 'abl', 'compileAll.p'), '-param', path.join(repoRoot, 'abl')], {
      env: { ...process.env, DLC: dlc },
      encoding: 'utf8',
    });
    const errors = out.split(/\r?\n/).filter((l) => l.startsWith('ERROR'));
    expect(errors, errors.join('\n')).toEqual([]);
    expect(out).toMatch(/OK .*ddServer\.p/);
  });
});
