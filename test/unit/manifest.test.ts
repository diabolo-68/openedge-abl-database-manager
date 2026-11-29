import { describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';

const root = path.resolve(__dirname, '../..');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const sources = fs
  .readdirSync(path.join(root, 'src'), { recursive: true })
  .filter((f) => String(f).endsWith('.ts'))
  .map((f) => fs.readFileSync(path.join(root, 'src', String(f)), 'utf8'))
  .join('\n');

describe('package.json manifest', () => {
  it('runs on the workspace side (dev containers / remote)', () => {
    expect(pkg.extensionKind).toEqual(['workspace']);
  });

  it('registers a handler for every contributed command', () => {
    const commands: string[] = pkg.contributes.commands.map((c: { command: string }) => c.command);
    expect(commands.length).toBeGreaterThan(0);
    for (const cmd of commands) {
      expect(sources, `missing registerCommand for ${cmd}`).toContain(`'${cmd}'`);
    }
  });

  it('uses the ablDbManager. prefix for commands and settings', () => {
    for (const c of pkg.contributes.commands) expect(c.command).toMatch(/^ablDbManager\./);
    for (const key of Object.keys(pkg.contributes.configuration.properties)) expect(key).toMatch(/^ablDbManager\./);
  });

  it('ships the ABL backend sources', () => {
    const ignore = fs.readFileSync(path.join(root, '.vscodeignore'), 'utf8');
    expect(ignore).toContain('!abl/**');
  });
});
