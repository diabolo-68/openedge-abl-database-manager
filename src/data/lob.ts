import * as fs from 'node:fs';
import * as path from 'node:path';
/** File extension for LOB content, from its first bytes */
export function sniffExtension(head: Buffer, type: 'blob' | 'clob'): string {
  if (type === 'clob') {
    const t = head.toString('utf8').trimStart();
    if (t.startsWith('{') || t.startsWith('[')) return 'json';
    if (t.startsWith('<')) return 'xml';
    return 'txt';
  }
  const sig: [number[], string][] = [
    [[0x89, 0x50, 0x4e, 0x47], 'png'],
    [[0xff, 0xd8, 0xff], 'jpg'],
    [[0x47, 0x49, 0x46, 0x38], 'gif'],
    [[0x25, 0x50, 0x44, 0x46], 'pdf'],
    [[0x50, 0x4b, 0x03, 0x04], 'zip'],
    [[0x42, 0x4d], 'bmp'],
  ];
  for (const [bytes, ext] of sig) if (bytes.every((b, i) => head[i] === b)) return ext;
  return 'bin';
}

/** LOB copies older than a day are removed (they may hold sensitive data and are re-created on demand) */
export function cleanLobCopies(dir: string, maxAgeMs = 24 * 3600 * 1000, now = Date.now()): string[] {
  if (!fs.existsSync(dir)) return [];
  const removed: string[] = [];
  for (const name of fs.readdirSync(dir)) {
    const f = path.join(dir, name);
    try {
      const st = fs.statSync(f);
      if (st.isFile() && now - st.mtimeMs > maxAgeMs) {
        fs.rmSync(f, { force: true });
        removed.push(f);
      }
    } catch {
      /* open in another program: next time */
    }
  }
  return removed;
}
