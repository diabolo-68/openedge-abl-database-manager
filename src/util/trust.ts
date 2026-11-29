/**
 * Workspace trust (Restricted Mode). ABL Database Manager starts OpenEdge sessions that run code chosen by the workspace: the
 * startup procedures and propath of openedge-project.json, the hooks procedure, extra startup parameters. In an
 * untrusted workspace nothing is started; the tree only shows the configuration. Pure module (unit tested).
 */

export const RESTRICTED_MODE_HINT = 'Restricted Mode: trust the workspace';

export class UntrustedWorkspaceError extends Error {
  constructor(readonly action: string) {
    super(`Restricted Mode: ABL Database Manager does not ${action} in an untrusted workspace, because it would run OpenEdge code of the workspace (startup procedures, propath, hooks). Trust the workspace to continue.`);
    this.name = 'UntrustedWorkspaceError';
  }
}

/** Throws when the workspace is not trusted */
export function requireTrust(isTrusted: boolean, action: string): void {
  if (!isTrusted) throw new UntrustedWorkspaceError(action);
}
