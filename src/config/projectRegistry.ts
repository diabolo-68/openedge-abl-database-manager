import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import type { Logger } from '../util/logger';
import { ConfigError, OpenEdgeProject, PROJECT_FILE, loadProject } from './projectConfig';

export interface ProjectEntry {
  /** Stable id: the project root folder (fs path) */
  id: string;
  project?: OpenEdgeProject;
  error?: string;
  /** workspace databases / quick connections: not an openedge-project.json */
  synthetic?: boolean;
}

/**
 * Finds every openedge-project.json in the workspace and keeps them up to date
 * (file edits and profile switches through .vscode/profile.json).
 */
export class ProjectRegistry implements vscode.Disposable {
  private readonly entries = new Map<string, ProjectEntry>();
  private readonly emitter = new vscode.EventEmitter<ProjectEntry | undefined>();
  private readonly disposables: vscode.Disposable[] = [];
  /** Fired with the changed entry, or undefined when the list changed */
  readonly onDidChange = this.emitter.event;

  constructor(private readonly logger: Logger) {
    const watcher = vscode.workspace.createFileSystemWatcher(`**/{${PROJECT_FILE},.vscode/profile.json}`);
    const onFile = (uri: vscode.Uri) => this.onFileEvent(uri);
    this.disposables.push(watcher, watcher.onDidChange(onFile), watcher.onDidCreate(onFile), watcher.onDidDelete(onFile));
    // deleting a whole project folder only reports the folder, not the openedge-project.json inside it
    const deletes = vscode.workspace.createFileSystemWatcher('**/*', true, true, false);
    this.disposables.push(deletes, deletes.onDidDelete((uri) => this.onPathDeleted(uri.fsPath)));
    this.disposables.push(vscode.workspace.onDidChangeWorkspaceFolders(() => void this.refresh()));
  }

  private extras: ProjectEntry[] = [];

  /** Projects of the workspace, plus (by default) the synthetic ones (workspace databases, quick connections) */
  list(includeExtras = true): ProjectEntry[] {
    const real = [...this.entries.values()].sort((a, b) => a.id.localeCompare(b.id));
    return includeExtras ? [...real, ...this.extras] : real;
  }

  get(id: string): ProjectEntry | undefined {
    return this.entries.get(id) ?? this.extras.find((e) => e.id === id);
  }

  /** Replaces the synthetic entries (fires a change only when they differ) */
  setExtras(list: ProjectEntry[]): void {
    const sig = (l: ProjectEntry[]) => JSON.stringify(l.map((e) => [e.id, e.project?.name, e.project && [...e.project.profiles.values()].map((p) => [p.oeversion, p.dbConnections])]));
    if (sig(list) === sig(this.extras)) return;
    this.extras = list;
    this.emitter.fire(undefined);
  }

  async refresh(): Promise<void> {
    const files = await vscode.workspace.findFiles(`**/${PROJECT_FILE}`, '**/{node_modules,.git,.builder}/**');
    const seen = new Set<string>();
    for (const f of files) {
      const id = path.dirname(f.fsPath);
      seen.add(id);
      this.load(id, false);
    }
    for (const id of [...this.entries.keys()]) if (!seen.has(id)) this.entries.delete(id);
    this.emitter.fire(undefined);
  }

  private load(id: string, fire = true): ProjectEntry {
    const configFile = path.join(id, PROJECT_FILE);
    let entry: ProjectEntry;
    try {
      entry = { id, project: loadProject(configFile) };
      this.logger.info(`project ${entry.project!.name} (${id}), profile ${entry.project!.activeProfile}`);
    } catch (e) {
      const msg = e instanceof ConfigError ? e.message : String(e);
      this.logger.error(`cannot load ${configFile}: ${msg}`);
      entry = { id, error: msg };
    }
    this.entries.set(id, entry);
    if (fire) this.emitter.fire(entry);
    return entry;
  }

  /** Forgets the projects located in a deleted folder */
  onPathDeleted(deleted: string): void {
    const norm = (p: string) => (process.platform === 'win32' ? p.toLowerCase() : p);
    const d = norm(path.resolve(deleted));
    let changed = false;
    for (const id of [...this.entries.keys()]) {
      const i = norm(path.resolve(id));
      if (i === d || i.startsWith(d + path.sep)) {
        this.entries.delete(id);
        changed = true;
      }
    }
    if (changed) this.emitter.fire(undefined);
  }

  private onFileEvent(uri: vscode.Uri): void {
    const isProfile = path.basename(uri.fsPath) === 'profile.json';
    const id = isProfile ? path.dirname(path.dirname(uri.fsPath)) : path.dirname(uri.fsPath);
    if (!isProfile && !fs.existsSync(uri.fsPath)) {
      if (this.entries.delete(id)) this.emitter.fire(undefined);
      return;
    }
    if (isProfile && !this.entries.has(id)) return;
    const before = this.entries.get(id);
    const after = this.load(id, false);
    if (!before) this.emitter.fire(undefined);
    else this.emitter.fire(after);
  }

  dispose(): void {
    this.emitter.dispose();
    for (const d of this.disposables) d.dispose();
  }
}
