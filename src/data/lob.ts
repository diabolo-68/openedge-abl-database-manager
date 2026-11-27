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
