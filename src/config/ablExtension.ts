import * as vscode from 'vscode';
import { OpenEdgeProject, ResolvedProfile, RuntimeEntry, resolveDlc, resolvePropath } from './projectConfig';

/** Marketplace id of the OpenEdge ABL extension (Riverside Software). */
export const ABL_EXTENSION_ID = 'RiversideSoftware.openedge-abl-lsp';

/** Subset of the API returned by the ABL extension's activate(). */
interface AblExtensionApi {
  getProjectInfo?(uri: string): Promise<{ propath?: string; projectRoot?: string } | undefined>;
}

export function ablExtension(): vscode.Extension<AblExtensionApi> | undefined {
  return vscode.extensions.getExtension<AblExtensionApi>(ABL_EXTENSION_ID);
}

/** Runtimes declared for the ABL extension: abl.configuration.runtimes / defaultRuntime. */
export function configuredRuntimes(): { runtimes: RuntimeEntry[]; defaultRuntime?: string } {
  const cfg = vscode.workspace.getConfiguration('abl.configuration');
  return {
    runtimes: cfg.get<RuntimeEntry[]>('runtimes') ?? [],
    defaultRuntime: cfg.get<string>('defaultRuntime') || undefined,
  };
}

export function dlcFor(profile: ResolvedProfile): string | undefined {
  const { runtimes, defaultRuntime } = configuredRuntimes();
  return resolveDlc(profile.oeversion, runtimes, defaultRuntime);
}

/**
 * Propath for the backend: the ABL extension's own computed propath when it is active (it knows
 * build directories, PL files, dependencies…), otherwise computed from buildPath like the extension does.
 */
export async function propathFor(project: OpenEdgeProject, profile: ResolvedProfile, dlc: string): Promise<string[]> {
  const ext = ablExtension();
  if (ext?.isActive && ext.exports?.getProjectInfo) {
    try {
      const info = await Promise.race([
        ext.exports.getProjectInfo(vscode.Uri.file(project.rootDir).toString()),
        new Promise<undefined>((r) => setTimeout(() => r(undefined), 3000)),
      ]);
      if (info?.propath) return info.propath.split(process.platform === 'win32' ? /[,;]/ : /[,:]/).filter(Boolean);
    } catch {
      /* fall back */
    }
  }
  return resolvePropath(project, profile, dlc);
}
