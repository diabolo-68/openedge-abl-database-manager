import { describe, expect, it } from 'vitest';
import { BackendError, MessageDecoder, encodeMessage } from '../../src/backend/protocol';
import { buildBackendArgs, splitArgs } from '../../src/backend/commandLine';

describe('framing protocol', () => {
  it('encodes a 10 digit length header', () => {
    const buf = encodeMessage({ id: 1, method: 'x' });
    const header = buf.subarray(0, 10).toString('ascii');
    expect(header).toMatch(/^\d{10}$/);
    expect(Number(header)).toBe(buf.length - 10);
  });

  it('counts UTF-8 bytes, not characters', () => {
    const buf = encodeMessage({ t: 'é東' });
    expect(Number(buf.subarray(0, 10).toString())).toBe(Buffer.byteLength(JSON.stringify({ t: 'é東' })));
  });

  it('decodes messages split across chunks and multiple messages per chunk', () => {
    const a = encodeMessage({ id: 1, result: 'Zürich' });
    const b = encodeMessage({ id: 2, result: [1, 2, 3] });
    const all = Buffer.concat([a, b]);
    const d = new MessageDecoder();
    const out: unknown[] = [];
    for (let i = 0; i < all.length; i += 3) out.push(...d.push(all.subarray(i, i + 3)));
    expect(out).toEqual([
      { id: 1, result: 'Zürich' },
      { id: 2, result: [1, 2, 3] },
    ]);
    expect(d.pendingBytes).toBe(0);
  });

  it('rejects a corrupt header', () => {
    expect(() => new MessageDecoder().push(Buffer.from('abcdefghij{}'))).toThrow(/invalid message header/);
  });

  it('exposes ABL message numbers on BackendError', () => {
    const e = new BackendError({ code: 2, message: 'boom', abl: [{ num: 138, msg: 'not on file' }] });
    expect(e.ablNumbers).toEqual([138]);
    expect(e.message).toBe('boom');
  });
});

describe('command line', () => {
  it('splits arguments with quotes', () => {
    expect(splitArgs(`-s 1000  -T "C:\\my temp" -param 'a b' ""`)).toEqual(['-s', '1000', '-T', 'C:\\my temp', '-param', 'a b', '']);
    expect(splitArgs(undefined)).toEqual([]);
  });

  it('builds the backend arguments with charset and extras', () => {
    const args = buildBackendArgs({
      dlc: '/dlc',
      serverProcedure: '/ext/abl/ddBoot.p',
      paramFile: '/w/p.json',
      logFile: '/w/log',
      tempDir: '/w/tmp',
      charset: 'ISO8859-1',
      projectExtraParameters: '-s 2000',
      userExtraParameters: '-cpstream utf-8',
    });
    expect(args.slice(0, 3)).toEqual(['-b', '-p', '/ext/abl/ddBoot.p']);
    expect(args).toContain('-param');
    expect(args[args.indexOf('-cpinternal') + 1]).toBe('iso8859-1');
    // user override wins: only one -cpstream
    expect(args.filter((a) => a === '-cpstream')).toHaveLength(1);
    expect(args.slice(-4)).toEqual(['-s', '2000', '-cpstream', 'utf-8']);
  });
});
