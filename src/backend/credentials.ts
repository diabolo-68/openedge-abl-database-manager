import type * as vscode from 'vscode';
import type { KeyValueStore } from '../state/stores';

export interface Credentials {
  user: string;
  password: string;
}

/** User id / password per database, kept in VS Code SecretStorage (never in settings or project files) */
export class CredentialStore {
  private static readonly PREFIX = 'ablDbManager.credentials:';
  /** globalState key of the list of keys with stored credentials (the secrets themselves stay in SecretStorage) */
  private static readonly KEYS = 'ablDbManager.credentialKeys';
  /** keys with stored credentials, for synchronous lookups (menus, tree) */
  private readonly known: Set<string>;

  constructor(
    private readonly secrets: vscode.SecretStorage,
    private readonly state?: KeyValueStore,
  ) {
    this.known = new Set(state?.get<string[]>(CredentialStore.KEYS, []) ?? []);
  }

  private async remember(key: string, stored: boolean): Promise<void> {
    const before = this.known.size;
    if (stored) this.known.add(key);
    else this.known.delete(key);
    if (this.known.size !== before) await this.state?.update(CredentialStore.KEYS, [...this.known].sort());
  }

  async get(key: string): Promise<Credentials | undefined> {
    const raw = await this.secrets.get(CredentialStore.PREFIX + key);
    if (!raw) {
      // removed outside ABL Database Manager (or a list written by another machine): forget the key too
      if (this.known.has(key)) await this.remember(key, false);
      return undefined;
    }
    try {
      const c = JSON.parse(raw) as Credentials;
      await this.remember(key, true);
      return typeof c.user === 'string' && typeof c.password === 'string' ? c : undefined;
    } catch {
      return undefined;
    }
  }

  has(key: string): boolean {
    return this.known.has(key);
  }

  async set(key: string, c: Credentials): Promise<void> {
    await this.secrets.store(CredentialStore.PREFIX + key, JSON.stringify(c));
    await this.remember(key, true);
  }

  async forget(key: string): Promise<void> {
    await this.secrets.delete(CredentialStore.PREFIX + key);
    await this.remember(key, false);
  }
}
