import * as vscode from 'vscode';
import type { DatabaseManagerApi } from '../../../src/extension';

import * as fs from 'node:fs';
import * as path from 'node:path';

const pkg = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../../../../package.json'), 'utf8')) as { publisher: string; name: string };
/** publisher.name, from package.json */
export const EXTENSION_ID = `${pkg.publisher}.${pkg.name}`;

export async function getApi(): Promise<DatabaseManagerApi> {
  const ext = vscode.extensions.getExtension<DatabaseManagerApi>(EXTENSION_ID);
  if (!ext) throw new Error(`extension ${EXTENSION_ID} not found`);
  return ext.isActive ? ext.exports : await ext.activate();
}

export async function waitFor<T>(fn: () => T | Promise<T>, what: string, timeoutMs = 30000): Promise<NonNullable<T>> {
  const start = Date.now();
  let last: unknown;
  while (Date.now() - start < timeoutMs) {
    try {
      const v = await fn();
      if (v) return v as NonNullable<T>;
    } catch (e) {
      last = e;
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`timeout waiting for ${what}${last ? ': ' + String(last) : ''}`);
}
