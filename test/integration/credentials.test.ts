import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AblBackend, DatabaseStatus } from '../../src/backend/backendClient';
import { needsCredentials, withCredentials } from '../../src/config/workspaceDatabases';
import { createTestDb, progresExe } from '../support/oe';
import { dlc, startBackend, workPath } from './fixture';

const work = workPath('integration-credentials');

describe.skipIf(!dlc)('connections with user id and password', () => {
  let b: AblBackend;

  beforeAll(async () => {
    // a database with a user: dd / s3cret
    createTestDb(dlc!, path.join(work, 'db'), 'sec');
    const p = path.join(work, 'adduser.p');
    fs.writeFileSync(p, 'create sec._User.\nassign sec._User._Userid = "dd" sec._User._Password = encode("s3cret").\nquit.\n');
    execFileSync(progresExe(dlc!), ['-b', '-db', path.join(work, 'db', 'sec'), '-1', '-p', p], { env: { ...process.env, DLC: dlc } });
    b = await startBackend('integration-credentials');
  });
  afterAll(async () => b?.stop());

  const connect = (c: string) => b.request<DatabaseStatus>('session.connect', { name: 'sec', connect: c });
  const base = `-db ${path.join(work, 'db', 'sec')} -1`;

  it('reports a wrong password as an error that asks for credentials', async () => {
    const st = await connect(withCredentials(base, 'dd', 'wrong'));
    expect(st.connected).toBe(false);
    expect(needsCredentials(st.error)).toBe(true);
  });

  it('connects with the right user id and password', async () => {
    const st = await connect(withCredentials(base, 'dd', 's3cret'));
    expect(st.connected).toBe(true);
    const who = await b.request<{ userid: string }>('session.info');
    expect(who).toBeDefined();
    await b.request('session.disconnect', { name: 'sec' });
  });

  it('does not log the password', async () => {
    const log = fs.readFileSync(b.logFile, 'utf8');
    expect(log).not.toContain('s3cret');
  });
});
