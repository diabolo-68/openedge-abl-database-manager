import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { databaseKey } from '../schema/dbGroups';
import type { Logger } from '../util/logger';
import { activeProfile } from './projectConfig';
import type { ProjectEntry, ProjectRegistry } from './projectRegistry';
import { QuickConnection, parseWorkspaceDatabases, quickConnectionSources, syntheticProject, workspaceDatabaseSources } from './workspaceDatabases';

/** Folder the Project Manager resolves its workspace databases file from: the .code-workspace folder, else the first folder */
export function workspaceRoot(): string | undefined {
  const wf = vscode.workspace.workspaceFile;
  if (wf?.scheme === 'file') return path.dirname(wf.fsPath);
  return vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
}

export function projectManagerFile(root: string): string {
  const configured = vscode.workspace.getConfiguration('openedge-abl-properties').get<string>('workspaceDatabasesFile', '.vscode/openedge-workspace-databases.json');
  const f = configured || '.vscode/openedge-workspace-databases.json';
  const absolute = path.isAbsolute(f) && (process.platform !== 'win32' || /^[a-zA-Z]:/.test(f));
  return absolute ? f : path.join(root, f);
}

/**
 * Keeps the synthetic projects of the registry up to date: the Project Manager's workspace databases and the quick
 * connections that no project uses.
 */
export class ExtraConnections implements vscode.Disposable {
  private readonly subs: vscode.Disposable[] = [];
  private computing = false;

  constructor(
    private readonly registry: ProjectRegistry,
    private readonly logger: Logger,
  ) {
    const watcher = vscode.workspace.createFileSystemWatcher('**/openedge-workspace-databases.json');
    const again = () => this.update();
    this.subs.push(watcher, watcher.onDidChange(again), watcher.onDidCreate(again), watcher.onDidDelete(again));
    this.subs.push(
      vscode.workspace.onDidChangeConfiguration((e) => {
        if (e.affectsConfiguration('datadigger.connections') || e.affectsConfiguration('openedge-abl-properties.workspaceDatabasesFile')) again();
      }),
      registry.onDidChange(() => again()),
    );
  }

  update(): void {
    if (this.computing) return;
    this.computing = true;
    try {
      const root = workspaceRoot();
      if (!root) {
        this.registry.setExtras([]);
        return;
      }
      const used = new Set<string>();
      for (const e of this.registry.list(false)) {
        if (!e.project) continue;
        for (const c of activeProfile(e.project).dbConnections) {
          const k = databaseKey(c.connect, e.project.rootDir);
          if (k) used.add(k);
        }
      }
      const sources = [];
      const pmFile = projectManagerFile(root);
      if (fs.existsSync(pmFile)) {
        try {
          sources.push(...workspaceDatabaseSources(parseWorkspaceDatabases(fs.readFileSync(pmFile, 'utf8')), root, pmFile, used));
        } catch (e) {
          this.logger.warn(`cannot read ${pmFile}: ${(e as Error).message}`);
        }
      }
      const quick = vscode.workspace.getConfiguration('datadigger').get<QuickConnection[]>('connections', []);
      sources.push(...quickConnectionSources(quick, root, used));
      const entries: ProjectEntry[] = sources.map((src) => ({ id: src.id, project: syntheticProject(src), synthetic: true }));
      this.registry.setExtras(entries);
    } finally {
      this.computing = false;
    }
  }

  dispose(): void {
    for (const s of this.subs) s.dispose();
  }
}
