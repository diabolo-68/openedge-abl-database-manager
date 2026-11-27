import * as fs from 'node:fs';

/** User template files (*.tpl, *.template, *.mustache) of a folder, sorted */
export function listTemplates(folder: string): string[] {
  try {
    return fs
      .readdirSync(folder)
      .filter((f) => /\.(tpl|template|mustache)$/i.test(f))
      .sort();
  } catch {
    return [];
  }
}
