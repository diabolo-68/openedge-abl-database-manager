import * as fs from 'node:fs';
import * as path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AblBackend } from '../../src/backend/backendClient';
import { dlc, startBackend, workPath } from './fixture';

/** VS Code keeps the backend's work folder deep in workspaceStorage: the temp programs must still compile there */
describe.skipIf(!dlc)('backend with a long work folder path', () => {
  let b: AblBackend;
  const deep = workPath('integration-longpath', 'user-data', 'User', 'workspaceStorage', '453ec3046d5db139b42f7e8c92e4ee44', 'diabolo-68.openedge-abl-database-manager', 'backend', '646575ab7b58');
  const out = (f: string) => workPath('integration-longpath', f);

  beforeAll(async () => {
    expect(path.join(deep, 'tmp').length).toBeGreaterThan(200);
    // the backend must create its work folder itself (the temp folder is no longer inside it)
    fs.rmSync(workPath('integration-longpath', 'user-data'), { recursive: true, force: true });
    b = await startBackend('integration-longpath', { workDir: deep });
  });
  afterAll(async () => b?.stop());

  it('dumps a table in .d format (compiles a temp program)', async () => {
    const r = await b.request<{ records: number }>('dump.dumpData', { db: 's2k', table: 'State', file: out('state.d') });
    expect(r.records).toBeGreaterThan(0);
    expect(fs.existsSync(out('state.d'))).toBe(true);
  });
});
