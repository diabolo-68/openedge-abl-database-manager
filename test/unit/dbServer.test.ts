import { describe, expect, it } from 'vitest';
import { holderState, isServerConnection, serverDatabase, startArgs, stopArgs } from '../../src/dbadmin/dbServer';
import { openEdgeEnv, openEdgeExecutable } from '../../src/dbadmin/openedgeProcess';

const none = () => false;

describe('database servers', () => {
  it('reads the state from the exit code of proutil -C holder', () => {
    expect(holderState(0)).toBe('stopped');
    expect(holderState(16)).toBe('running');
    expect(holderState(14)).toBe('running');
    expect(holderState(2)).toBe('unknown');
    expect(holderState(null)).toBe('unknown');
  });

  it('can start / stop client-server databases of this machine only', () => {
    expect(isServerConnection('-db /db/s2k -H localhost -S 20000')).toBe(true);
    expect(isServerConnection('-db /db/s2k -S 20000')).toBe(true);
    expect(isServerConnection('-db /db/s2k -1')).toBe(false);
    expect(isServerConnection('-db s2k -H dbserver -S 20000')).toBe(false);
    expect(isServerConnection('-db /db/s2k -s 200')).toBe(false); // -s: stack size, not the port
  });

  it('finds the database file: connected database, -db path, or workspace database of the Project Manager', () => {
    const base = { platform: 'linux' as const, name: 'fw', rootDir: '/work/app', exists: none };
    expect(serverDatabase({ ...base, connect: '-db fw -H localhost -S 20000', physicalName: '/dbs/fw.db' })).toEqual({ dbPath: '/dbs/fw', host: 'localhost', port: '20000', parameters: [] });
    expect(serverDatabase({ ...base, connect: '-db ../db/fw -H localhost -S 20000', exists: (f) => f === '/work/db/fw.db' }).dbPath).toBe('/work/db/fw');
    const ws = [{ name: 'FrameworkDB', path: 'db/framework', server: 'localhost', port: '20000', parameters: '-B 10000 -L "50000"' }];
    expect(serverDatabase({ ...base, connect: '-db fw -H localhost -S 20000', workspaceDatabases: ws, workspaceRoot: '/work' })).toEqual({
      dbPath: '/work/db/framework',
      host: 'localhost',
      port: '20000',
      parameters: ['-B', '10000', '-L', '50000'],
    });
  });

  it('explains what is missing', () => {
    const base = { platform: 'linux' as const, name: 'fw', rootDir: '/w', exists: none };
    expect(() => serverDatabase({ ...base, connect: '-db /db/fw -1' })).toThrow(/not a client-server connection/);
    expect(() => serverDatabase({ ...base, connect: '-db fw -H dbserver -S 1' })).toThrow(/dbserver is another machine/);
    expect(() => serverDatabase({ ...base, connect: '-db fw -H localhost -S 1' })).toThrow(/database file of fw is unknown/);
  });

  it('builds the broker and shutdown arguments (no shell: an argument array)', () => {
    const s = { dbPath: '/my dbs/fw', host: 'localhost', port: '20000', parameters: ['-B', '1000'] };
    expect(startArgs(s)).toEqual(['/my dbs/fw', '-H', 'localhost', '-S', '20000', '-B', '1000']);
    expect(stopArgs(s)).toEqual(['/my dbs/fw', '-by']);
  });

  it('runs the utilities of $DLC/bin with DLC set', () => {
    expect(openEdgeExecutable('/usr/dlc', '_proutil', 'linux')).toBe('/usr/dlc/bin/_proutil');
    expect(openEdgeExecutable('C:\\dlc', '_mprosrv', 'win32')).toBe('C:\\dlc\\bin\\_mprosrv.exe');
    const env = openEdgeEnv('/usr/dlc', { PATH: '/usr/bin' }, 'linux');
    expect(env.DLC).toBe('/usr/dlc');
    expect(env.PATH).toBe('/usr/dlc/bin:/usr/bin');
  });
});
