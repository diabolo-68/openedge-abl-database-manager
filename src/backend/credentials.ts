import type * as vscode from 'vscode';

export interface Credentials {
  user: string;
  password: string;
}

/** User id / password per database, kept in VS Code SecretStorage (never in settings or project files) */
export class CredentialStore {
  private static readonly PREFIX = 'datadigger.credentials:';
  /** keys with stored credentials (sync lookups for menus); the secrets themselves stay in SecretStorage */
  private readonly known = new Set<string>();

  constructor(private readonly secrets: vscode.SecretStorage) {}

  async get(key: string): Promise<Credentials | undefined> {
    const raw = await this.secrets.get(CredentialStore.PREFIX + key);
    if (!raw) return undefined;
    try {
      const c = JSON.parse(raw) as Credentials;
      this.known.add(key);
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
    this.known.add(key);
  }

  async forget(key: string): Promise<void> {
    await this.secrets.delete(CredentialStore.PREFIX + key);
    this.known.delete(key);
  }
}
