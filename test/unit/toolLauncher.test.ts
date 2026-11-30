import { describe, expect, it } from 'vitest';
import { ToolEnvironment, isInUseError, isSingleUser, planTool, reconnectWhenFree, toolConnections } from '../../src/tools/toolLauncher';

const winDlc = 'C:\\Progress\\OpenEdge128';
const env = (e: Partial<ToolEnvironment>): ToolEnvironment => ({
  platform: 'win32',
  dlc: winDlc,
  mode: 'auto',
  exists: (f) => f.endsWith('prowin.exe'),
  ...e,
});
const launch = { launcher: '/ext/abl/ddTool.p', paramFile: '/tmp/p.json' };

describe('which OpenEdge tool is started', () => {
  it('starts the GUI version locally on Windows', () => {
    const p = planTool(env({}), launch);
    expect(p.ui).toBe('gui');
    expect(p.executable).toBe('C:\\Progress\\OpenEdge128\\bin\\prowin.exe');
    expect(p.reason).toMatch(/local Windows: GUI/);
  });

  it('falls back to prowin32.exe, then to the character version', () => {
    expect(planTool(env({ exists: (f) => f.endsWith('prowin32.exe') }), launch).executable).toMatch(/prowin32\.exe$/);
    const p = planTool(env({ exists: () => false }), launch);
    expect(p.ui).toBe('terminal');
    expect(p.executable).toBe('C:\\Progress\\OpenEdge128\\bin\\_progres.exe');
  });

  it('starts the character version locally on Linux', () => {
    const p = planTool(env({ platform: 'linux', dlc: '/usr/dlc' }), launch);
    // through /usr/bin/env: the VS Code terminal would set TERM=xterm-256color, unknown to protermcap
    expect(p).toMatchObject({ ui: 'terminal', executable: '/usr/bin/env', program: '/usr/dlc/bin/_progres' });
    expect(p.args.slice(0, 2)).toEqual(['TERM=xterm', '/usr/dlc/bin/_progres']);
    expect(p.reason).toMatch(/no GUI version on linux/);
    expect(planTool(env({ platform: 'linux', dlc: '/usr/dlc', term: 'vt220' }), launch).args[0]).toBe('TERM=vt220');
  });

  it('uses the OpenEdge inside a dev container, WSL or SSH remote — never the Windows host', () => {
    for (const remoteName of ['dev-container', 'wsl', 'ssh-remote', 'codespaces']) {
      const p = planTool(env({ platform: 'linux', dlc: '/usr/dlc', remoteName }), launch);
      expect(p).toMatchObject({ ui: 'terminal', program: '/usr/dlc/bin/_progres' });
      expect(p.reason).toContain('/usr/dlc');
    }
    expect(planTool(env({ platform: 'linux', dlc: '/usr/dlc', remoteName: 'dev-container' }), launch).reason).toMatch(/^dev container: character version/);
  });

  it('uses the character version on a remote Windows host (a GUI would open on the remote desktop)', () => {
    expect(planTool(env({ remoteName: 'ssh-remote' }), launch).ui).toBe('terminal');
  });

  it('honours ablDbManager.tools.mode', () => {
    expect(planTool(env({ mode: 'terminal' }), launch).ui).toBe('terminal');
    expect(planTool(env({ mode: 'gui', remoteName: 'ssh-remote' }), launch).ui).toBe('gui');
    expect(() => planTool(env({ mode: 'gui', platform: 'linux', dlc: '/usr/dlc' }), launch)).toThrow(/only exists on Windows/);
    expect(() => planTool(env({ mode: 'gui', exists: () => false }), launch)).toThrow(/prowin\.exe/);
  });

  it('builds the arguments with the project charset and parameters', () => {
    const gui = planTool(env({}), { ...launch, charset: 'ISO8859-1', extraParameters: ['-s', '2000'] });
    expect(gui.args).toEqual(['-p', '/ext/abl/ddTool.p', '-param', '/tmp/p.json', '-cpinternal', 'iso8859-1', '-s', '2000']);
    const tty = planTool(env({ platform: 'linux', dlc: '/usr/dlc' }), { ...launch, charset: 'iso8859-1' });
    expect(tty.args).toEqual(['TERM=xterm', '/usr/dlc/bin/_progres', '-p', '/ext/abl/ddTool.p', '-param', '/tmp/p.json', '-cpinternal', 'iso8859-1', '-cpstream', 'iso8859-1']);
  });

  it('lets the installation decide the GUI code page when the project has no charset', () => {
    expect(planTool(env({}), launch).args).toEqual(['-p', '/ext/abl/ddTool.p', '-param', '/tmp/p.json']);
    expect(planTool(env({}), { ...launch, charset: 'utf-8' }).args).toContain('-cpinternal');
  });

  it('always gives the character client a single-byte code page (error 3624 without DBE)', () => {
    const tty = (o: { charset?: string; databaseCodepage?: string }) => planTool(env({ mode: 'terminal' }), { ...launch, ...o });
    expect(tty({ charset: 'UTF-8', databaseCodepage: 'ISO8859-15' }).args.slice(4)).toEqual(['-cpinternal', 'iso8859-15', '-cpstream', 'iso8859-15']);
    expect(tty({ databaseCodepage: '1252' }).args.slice(4)).toEqual(['-cpinternal', '1252', '-cpstream', '1252']);
    expect(tty({ charset: 'utf-8', databaseCodepage: 'utf-8' }).args.slice(4)).toEqual(['-cpinternal', 'iso8859-1', '-cpstream', 'iso8859-1']);
    expect(tty({ charset: 'utf-8' }).reason).toMatch(/needs DBE/);
    expect(tty({}).args).toContain('iso8859-1');
    // explicit parameters of the project are kept as they are
    expect(planTool(env({ mode: 'terminal' }), { ...launch, extraParameters: ['-cpinternal', '1250', '-cpstream', '1250'] }).args).toEqual([
      '-p', '/ext/abl/ddTool.p', '-param', '/tmp/p.json', '-cpinternal', '1250', '-cpstream', '1250',
    ]);
  });
});

describe('tool connections', () => {
  it('adds -RO when ABL Database Manager is read-only', () => {
    expect(toolConnections([{ connect: '-db a -1' }, { connect: '-db b -RO' }], true)).toEqual([{ connect: '-db a -1 -RO' }, { connect: '-db b -RO' }]);
    expect(toolConnections([{ connect: '-db a' }], false)).toEqual([{ connect: '-db a' }]);
  });
  it('recognises single-user connections', () => {
    expect(isSingleUser('-db a -1')).toBe(true);
    expect(isSingleUser('-db a -1 -RO')).toBe(true);
    expect(isSingleUser('-db a -H h -S -10')).toBe(false);
    expect(isSingleUser('-db a1')).toBe(false);
  });
});

describe('reconnect after a tool', () => {
  const inUse = () => new Error('** The database db/s2k is in use in single-user mode. (263)');

  it('recognises the "in use" error', () => {
    expect(isInUseError(inUse().message)).toBe(true);
    expect(isInUseError('** Could not connect to server (1432)')).toBe(false);
  });

  it('retries while the database is in use', async () => {
    let calls = 0;
    await reconnectWhenFree(async () => {
      if (++calls < 3) throw inUse();
    }, 10, 1);
    expect(calls).toBe(3);
  });

  it('gives up after the last try, and at once on another error', async () => {
    let calls = 0;
    await expect(reconnectWhenFree(async () => (calls++, Promise.reject(inUse())), 4, 1)).rejects.toThrow('(263)');
    expect(calls).toBe(4);
    calls = 0;
    await expect(reconnectWhenFree(async () => (calls++, Promise.reject(new Error('bad password'))), 4, 1)).rejects.toThrow('bad password');
    expect(calls).toBe(1);
  });
});
