import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import { CredentialStore } from '../../src/backend/credentials';
import { cleanLobCopies } from '../../src/data/lob';
import { isInside } from '../../src/config/projectConfig';
import { isRowAction, rowidList } from '../../src/data/messages';
import { isMonitorTab } from '../../src/monitor/messages';
import { MemoryStore } from '../../src/state/stores';

/** In-memory vscode.SecretStorage */
class FakeSecrets {
  readonly data = new Map<string, string>();
  async get(k: string) {
    return this.data.get(k);
  }
  async store(k: string, v: string) {
    this.data.set(k, v);
  }
  async delete(k: string) {
    this.data.delete(k);
  }
}

const secrets = () => new FakeSecrets() as unknown as ConstructorParameters<typeof CredentialStore>[0];

describe('stored credentials', () => {
  it('are known after a restart without reading the secrets (menus, tree)', async () => {
    const s = secrets();
    const state = new MemoryStore();
    await new CredentialStore(s, state).set('db1', { user: 'dd', password: 's3cret' });
    const afterRestart = new CredentialStore(s, state);
    expect(afterRestart.has('db1')).toBe(true);
    // only the key list is in globalState, never the password
    expect(JSON.stringify([...state.data.values()])).not.toContain('s3cret');
    await afterRestart.forget('db1');
    expect(new CredentialStore(s, state).has('db1')).toBe(false);
  });

  it('forget a key whose secret was removed elsewhere', async () => {
    const s = secrets();
    const state = new MemoryStore();
    const store = new CredentialStore(s, state);
    await store.set('db1', { user: 'dd', password: 'x' });
    await (s as unknown as FakeSecrets).delete('ablDbManager.credentials:db1');
    expect(await store.get('db1')).toBeUndefined();
    expect(store.has('db1')).toBe(false);
    expect(new CredentialStore(s, state).has('db1')).toBe(false);
  });
});

describe('copies of LOBs', () => {
  it('are removed after a day', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dd-lob-'));
    const old = path.join(dir, 'Employee.Photo.1.png');
    const fresh = path.join(dir, 'Employee.Photo.2.png');
    fs.writeFileSync(old, 'x');
    fs.writeFileSync(fresh, 'y');
    const twoDaysAgo = (Date.now() - 2 * 24 * 3600 * 1000) / 1000;
    fs.utimesSync(old, twoDaysAgo, twoDaysAgo);
    expect(cleanLobCopies(dir)).toEqual([old]);
    expect(fs.existsSync(fresh)).toBe(true);
    expect(cleanLobCopies(path.join(dir, 'missing'))).toEqual([]);
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

describe('deleted project folders', () => {
  it('contain their projects (case-insensitive on Windows only)', () => {
    expect(isInside('/ws/app/sub', '/ws/app', 'linux')).toBe(true);
    expect(isInside('/ws/app', '/ws/app', 'linux')).toBe(true);
    expect(isInside('/ws/application', '/ws/app', 'linux')).toBe(false);
    expect(isInside('/ws/App/sub', '/ws/app', 'linux')).toBe(false);
    expect(isInside('C:\\WS\\App\\sub', 'c:\\ws\\app', 'win32')).toBe(true);
    expect(isInside('C:\\ws\\application', 'C:\\ws\\app', 'win32')).toBe(false);
  });
});

describe('messages from the webviews', () => {
  it('only name known row actions', () => {
    expect(isRowAction('delete')).toBe(true);
    expect(isRowAction('views')).toBe(true);
    expect(isRowAction('../../workbench.action.quit')).toBe(false);
    expect(isRowAction(undefined)).toBe(false);
  });

  it('carry rowids as strings only', () => {
    expect(rowidList(['0x1', 2, null, '0x3'])).toEqual(['0x1', '0x3']);
    expect(rowidList('0x1')).toEqual([]);
  });

  it('only switch to known monitor tabs', () => {
    expect(isMonitorTab('locks')).toBe(true);
    expect(isMonitorTab('constructor')).toBe(false);
  });
});
