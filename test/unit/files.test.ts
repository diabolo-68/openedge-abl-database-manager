import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { removeFile, writePrivateFile } from '../../src/util/files';
import { escapeHtml } from '../../src/util/html';

describe('files holding secrets', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dd-files-'));
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it('are readable by the owner only on Linux / Unix, also when the file already existed', () => {
    const f = path.join(dir, 'p.json');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(f, 'old', { mode: 0o644 });
    writePrivateFile(f, '{"connect":"-P s3cret"}');
    expect(fs.readFileSync(f, 'utf8')).toBe('{"connect":"-P s3cret"}');
    if (process.platform !== 'win32') expect(fs.statSync(f).mode & 0o777).toBe(0o600);
  });

  it('are removed without failing when already gone', () => {
    const f = path.join(dir, 'gone.json');
    fs.mkdirSync(dir, { recursive: true });
    writePrivateFile(f, 'x');
    removeFile(f);
    expect(fs.existsSync(f)).toBe(false);
    expect(() => removeFile(f)).not.toThrow();
  });
});

describe('HTML of the webview pages', () => {
  it('escapes values coming from the database or the workspace', () => {
    expect(escapeHtml(`Edit Customer 1 | </title><meta http-equiv="refresh" content="0;url='x'">`)).toBe(
      'Edit Customer 1 | &lt;/title&gt;&lt;meta http-equiv=&quot;refresh&quot; content=&quot;0;url=&#39;x&#39;&quot;&gt;',
    );
    expect(escapeHtml('a & b')).toBe('a &amp; b');
  });
});
