import * as fs from 'node:fs';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import { RESTRICTED_MODE_HINT, UntrustedWorkspaceError, requireTrust } from '../../src/util/trust';
import { repoRoot } from '../support/oe';

interface Manifest {
  capabilities?: {
    untrustedWorkspaces?: { supported: boolean | 'limited'; description?: string; restrictedConfigurations?: string[] };
    virtualWorkspaces?: { supported: boolean; description?: string };
  };
  contributes: { configuration: { properties: Record<string, unknown> } };
}

const pkg = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8')) as Manifest;

describe('workspace trust', () => {
  it('lets everything run in a trusted workspace', () => {
    expect(() => requireTrust(true, 'start the OpenEdge backend')).not.toThrow();
  });

  it('refuses to start OpenEdge in Restricted Mode, with an explanation', () => {
    let error: unknown;
    try {
      requireTrust(false, 'start the OpenEdge backend');
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(UntrustedWorkspaceError);
    expect((error as Error).message).toMatch(/does not start the OpenEdge backend in an untrusted workspace/);
    expect((error as Error).message).toMatch(/Trust the workspace/);
    expect(RESTRICTED_MODE_HINT).toMatch(/Restricted Mode/);
  });

  it('declares limited support for untrusted workspaces in the manifest', () => {
    const u = pkg.capabilities?.untrustedWorkspaces;
    expect(u?.supported).toBe('limited');
    expect(u?.description).toMatch(/Restricted Mode/);
    // the settings that choose code, files or connections are ignored from an untrusted workspace
    expect(u?.restrictedConfigurations).toEqual(expect.arrayContaining(['ablDbManager.backend.extraParameters', 'ablDbManager.hooks.procedure']));
    for (const key of u?.restrictedConfigurations ?? []) expect(pkg.contributes.configuration.properties, key).toHaveProperty([key]);
  });

  it('declares that virtual workspaces are not supported', () => {
    expect(pkg.capabilities?.virtualWorkspaces?.supported).toBe(false);
  });
});
