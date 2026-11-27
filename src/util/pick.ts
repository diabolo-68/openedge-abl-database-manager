import * as vscode from 'vscode';
import type { ProjectSession, SessionManager } from '../backend/sessionManager';

/** Picks a project session: the only one, the one given, or asks. */
export async function pickSession(sessions: SessionManager, arg?: unknown): Promise<ProjectSession | undefined> {
  const list = sessions.list();
  if (arg && typeof arg === 'object' && 'sessionId' in arg) {
    const s = sessions.get(String((arg as { sessionId: string }).sessionId));
    if (s) return s;
  }
  if (typeof arg === 'string' && sessions.get(arg)) return sessions.get(arg);
  if (list.length <= 1) return list[0];
  const pick = await vscode.window.showQuickPick(
    list.map((s) => ({ label: s.label, description: s.id, s })),
    { placeHolder: 'OpenEdge project' },
  );
  return pick?.s;
}
