import * as vscode from 'vscode';
import type { DataDiggerApi } from '../../../src/extension';

export const EXTENSION_ID = 'datadigger-reloaded.datadigger-reloaded';

export async function getApi(): Promise<DataDiggerApi> {
  const ext = vscode.extensions.getExtension<DataDiggerApi>(EXTENSION_ID);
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
