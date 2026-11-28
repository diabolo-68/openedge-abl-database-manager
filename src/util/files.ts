import * as fs from 'node:fs';

/**
 * Writes a file that may hold secrets (connect strings with -P, tokens): readable by the owner only on Linux / Unix
 * (Windows keeps the ACL of the extension storage folder, which belongs to the user).
 */
export function writePrivateFile(file: string, content: string, platform: NodeJS.Platform = process.platform): void {
  fs.writeFileSync(file, content, { encoding: 'utf8', mode: 0o600 });
  // mode only applies when the file is created: tighten an existing one too
  if (platform !== 'win32') fs.chmodSync(file, 0o600);
}

/** Deletes a file, ignoring a file that is already gone */
export function removeFile(file: string): void {
  try {
    fs.rmSync(file, { force: true });
  } catch {
    /* locked or already removed: nothing more to do */
  }
}
