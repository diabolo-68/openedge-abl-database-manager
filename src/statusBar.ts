import * as vscode from 'vscode';
import type { SessionManager, ProjectSession } from './backend/sessionManager';

/** Status bar item: backend state, connected databases and active profile. */
export class StatusBar implements vscode.Disposable {
  private readonly item = vscode.window.createStatusBarItem('ablDbManager.status', vscode.StatusBarAlignment.Left, 50);
  private readonly sub: vscode.Disposable;

  constructor(private readonly sessions: SessionManager) {
    this.item.name = 'ABL Database Manager';
    this.item.command = 'ablDbManager.focus';
    this.sub = sessions.onDidChange(() => this.render());
    this.render();
  }

  static describe(s: ProjectSession): string {
    const dbs = s.databases();
    const connected = dbs.filter((d) => d.status?.connected).length;
    switch (s.state) {
      case 'ready':
        return `${s.label}: ${connected}/${dbs.length} DB (${s.project?.activeProfile})`;
      case 'starting':
        return `${s.label}: starting…`;
      case 'idle':
        return `${s.label}: not started`;
      default:
        return `${s.label}: ${s.state} — ${s.error ?? ''}`;
    }
  }

  render(): void {
    const list = this.sessions.list();
    if (!list.length) {
      this.item.hide();
      return;
    }
    const starting = list.some((s) => s.state === 'starting');
    const failed = list.some((s) => ['failed', 'noRuntime', 'configError'].includes(s.state));
    const connected = list.reduce((n, s) => n + s.databases().filter((d) => d.status?.connected).length, 0);
    const total = list.reduce((n, s) => n + s.databases().length, 0);
    const icon = starting ? '$(sync~spin)' : failed ? '$(warning)' : '$(database)';
    this.item.text = `${icon} ${connected}/${total}`;
    this.item.tooltip = new vscode.MarkdownString(['**ABL Database Manager**', ...list.map((s) => `- ${StatusBar.describe(s)}`)].join('\n'));
    this.item.backgroundColor = failed ? new vscode.ThemeColor('statusBarItem.warningBackground') : undefined;
    this.item.show();
  }

  get text(): string {
    return this.item.text;
  }

  dispose(): void {
    this.sub.dispose();
    this.item.dispose();
  }
}
