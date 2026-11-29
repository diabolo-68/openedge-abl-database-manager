import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import type { SessionManager } from '../backend/sessionManager';
import type { SchemaNode, SchemaTreeProvider } from '../schema/schemaTree';
import type { SequenceInfo, TenantInfo } from '../schema/types';
import { cleanLobCopies, sniffExtension } from '../data/lob';

interface LobArg {
  sessionId: string;
  db: string;
  table: string;
  rowid: string;
  field: string;
  /** false: return the file without opening it */
  show?: boolean;
}

export function registerEnvironmentCommands(sessions: SessionManager, tree: SchemaTreeProvider, storage: string): vscode.Disposable[] {
  cleanLobCopies(path.join(storage, 'lob'));
  const wrap =
    <A, R>(fn: (arg?: A) => Promise<R>) =>
    async (arg?: A): Promise<R | undefined> => {
      try {
        return await fn(arg);
      } catch (e) {
        void vscode.window.showErrorMessage(`ABL Database Manager: ${(e as Error).message}`);
        return undefined;
      }
    };

  return [
    vscode.commands.registerCommand(
      'ablDbManager.editSequence',
      wrap(async (arg?: SchemaNode | { sessionId: string; db: string; name: string; value?: number }) => {
        let session;
        let db: string;
        let seq: Pick<SequenceInfo, 'name' | 'current'>;
        if (arg && 'kind' in arg && arg.kind === 'sequence') {
          session = arg.session;
          db = arg.db;
          seq = arg.sequence;
        } else if (arg && 'sessionId' in arg) {
          session = sessions.get(arg.sessionId);
          db = arg.db;
          seq = { name: arg.name, current: null };
        } else throw new Error('Select a sequence in the ABL Database Manager tree');
        if (!session) throw new Error('unknown project');
        if (session.isReadOnly(db)) throw new Error(`${db} is read-only`);
        let value = arg && 'value' in arg ? arg.value : undefined;
        if (value === undefined) {
          const text = await vscode.window.showInputBox({
            title: `Set sequence ${db}.${seq.name}`,
            value: seq.current === null ? '' : String(seq.current),
            validateInput: (v) => (/^-?\d+$/.test(v.trim()) ? undefined : 'An integer value'),
          });
          if (text === undefined) return undefined;
          value = Number(text.trim());
        }
        const r = await session.request<{ current: number }>('schema.setSequence', { db, name: seq.name, value });
        tree.refresh();
        return r.current;
      }),
    ),
    vscode.commands.registerCommand(
      'ablDbManager.setTenant',
      wrap(async (arg?: SchemaNode | { sessionId: string; db: string; tenant?: string }) => {
        let session;
        let db: string;
        if (arg && 'kind' in arg && arg.kind === 'db') {
          session = arg.session;
          db = arg.db.name;
        } else if (arg && 'sessionId' in arg) {
          session = sessions.get(arg.sessionId);
          db = arg.db;
        } else throw new Error('Select a database in the ABL Database Manager tree');
        if (!session) throw new Error('unknown project');
        const info = await session.request<TenantInfo>('session.tenants', { db });
        if (!info.multiTenant) throw new Error(`${db} is not a multi-tenant database`);
        let tenant = arg && 'tenant' in arg ? arg.tenant : undefined;
        if (!tenant) {
          const pick = await vscode.window.showQuickPick(
            info.tenants.map((t) => ({ label: t.name, description: `${t.type} (${t.id})${t.name === info.effective ? ' — current' : ''}` })),
            { placeHolder: `Effective tenant for ${db} (needs a super-tenant user)` },
          );
          if (!pick) return undefined;
          tenant = pick.label;
        }
        const r = await session.request<{ effective: string }>('session.setTenant', { db, tenant });
        session.setTenantOf(db, r.effective);
        session.schema.clear(db);
        tree.refresh();
        return r.effective;
      }),
    ),
    vscode.commands.registerCommand(
      'ablDbManager.openLob',
      wrap(async (arg?: LobArg) => {
        if (!arg?.rowid) throw new Error('No record');
        const session = sessions.get(arg.sessionId);
        if (!session) throw new Error('unknown project');
        const dir = path.join(storage, 'lob');
        fs.mkdirSync(dir, { recursive: true });
        const base = path.join(dir, `${arg.table}.${arg.field}.${arg.rowid.replace(/[^\w]/g, '')}`);
        const tmp = `${base}.tmp`;
        await session.request('query.saveLob', { db: arg.db, table: arg.table, rowid: arg.rowid, field: arg.field, file: tmp });
        const fields = await session.schema.fields(arg.db, arg.table);
        const type = (fields.find((f) => f.name.toLowerCase() === arg.field.toLowerCase())?.type.toLowerCase() === 'clob' ? 'clob' : 'blob') as 'blob' | 'clob';
        const fd = fs.openSync(tmp, 'r');
        const head = Buffer.alloc(16);
        fs.readSync(fd, head, 0, 16, 0);
        fs.closeSync(fd);
        const file = `${base}.${sniffExtension(head, type)}`;
        fs.renameSync(tmp, file);
        if (arg.show !== false) await vscode.commands.executeCommand('vscode.open', vscode.Uri.file(file), { preview: true });
        return file;
      }),
    ),
  ];
}
