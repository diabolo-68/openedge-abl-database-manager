// @vitest-environment jsdom
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { connectOption, databaseLogPath, localDatabasePath } from '../../src/config/localDatabase';
import { Highlighter, contrastingTextColor, sanitizeHighlightRules } from '../../src/logs/highlight';
import {
  collectFilterOptions,
  countLines,
  logEntryFilter,
  normalizeLogColumns,
  normalizeLogViewOptions,
  parseLog,
  parseLogLine,
} from '../../src/logs/logParser';
import { LogTail, decodeLogText, formatBytes } from '../../src/logs/logTail';
import type { FromLog, ToLog } from '../../src/logs/messages';
import { LogView } from '../../webview/logView';

const LOG = [
  '[2026/09/03@14:25:31.123+0200] P-1234 T-5678 I BROKER  0: (452)   Login by set on CON:.',
  '',
  '[2026/09/03@14:25:32.000+0200] P-4321 T-1 W ABL     5: (5408)  WARNING: -nb exceeded.',
  '[2026/09/03@14:25:33.000+0200] P-4321 T-1 F ABL     5: (1124)  Wrong dbkey in block.',
  '[2026/09/03@14:25:34.000+0200] P-1234 T-5678 I BROKER  0: (-----) Begin ABNORMAL shutdown code 2',
  'continuation text without a prefix',
].join('\n');

describe('database log parser (ported from the Project Manager)', () => {
  it('splits a standard line into columns', () => {
    expect(parseLogLine(LOG.split('\n')[0], 7)).toEqual({
      line: 7,
      timestamp: '2026/09/03 14:25:31.123+0200',
      pid: '1234',
      tid: '5678',
      severity: 'I',
      process: 'BROKER 0',
      messageNumber: '452',
      message: 'Login by set on CON:.',
      level: 'info',
    });
  });

  it('reads the lines of utilities and single-user sessions (no user number), as OpenEdge 12.8 writes them', () => {
    const util = parseLogLine('[2026/11/28@21:55:25.849+0100] P-62372 T-56596 I DBUTIL : (451) procopy get default SQL DBA session begin for set on batch.', 10);
    expect(util).toMatchObject({ process: 'DBUTIL', messageNumber: '451', message: 'procopy get default SQL DBA session begin for set on batch.' });
    const abl = parseLogLine('[2026/11/28@21:55:36.653+0100] P-52640 T-50156 I ABL : (451) Single-user session begin for set on CON:.', 18);
    expect(abl).toMatchObject({ process: 'ABL', messageNumber: '451', message: 'Single-user session begin for set on CON:.' });
    expect(collectFilterOptions([util, abl]).processes).toEqual(['ABL', 'DBUTIL']);
  });

  it('keeps the file line numbers when skipping blank lines', () => {
    const entries = parseLog(LOG, 10);
    expect(entries.map((e) => e.line)).toEqual([10, 12, 13, 14, 15]);
    expect(entries.map((e) => e.level)).toEqual(['info', 'warning', 'error', 'error', 'info']);
    expect(entries[3].messageNumber).toBe('');
    expect(entries[4].message).toBe('continuation text without a prefix');
  });

  it('counts lines with and without a trailing newline', () => {
    expect(countLines('')).toBe(0);
    expect(countLines('a\nb\n')).toBe(2);
    expect(countLines('a\nb')).toBe(2);
  });

  it('filters by level, process, PID, message number and search text', () => {
    const entries = parseLog(LOG);
    const lines = (f: Parameters<typeof logEntryFilter>[0]) => entries.filter(logEntryFilter(f)).map((e) => e.line);
    expect(lines({ level: 'error' })).toEqual([4, 5]);
    expect(lines({ level: 'warning' })).toEqual([3, 4, 5]);
    expect(lines({ process: 'ABL' })).toEqual([3, 4]);
    expect(lines({ pid: '1234' })).toEqual([1, 5]);
    expect(lines({ messageNumber: '(1124)' })).toEqual([4]);
    expect(lines({ searchText: 'dbkey' })).toEqual([4]);
    expect(lines({ searchText: '^2026.*abnormal', searchRegex: true })).toEqual([5]);
  });

  it('collects distinct processes and numerically sorted PIDs', () => {
    expect(collectFilterOptions(parseLog(LOG))).toEqual({ processes: ['ABL', 'BROKER'], pids: ['1234', '4321'] });
  });

  it('normalizes stored column layouts and view options', () => {
    const cols = normalizeLogColumns([
      { id: 'message', visible: true, width: 2000 },
      { id: 'pid', visible: false, width: 5000 },
      { id: 'pid', visible: true, width: 10 },
      { id: 'bogus', visible: true, width: 10 },
    ]);
    expect(cols.slice(0, 2)).toEqual([
      { id: 'message', visible: true, width: 2000 },
      { id: 'pid', visible: false, width: 800 },
    ]);
    expect(cols).toHaveLength(8);
    expect(normalizeLogColumns([{ id: 'pid', visible: false, width: 50 }]).some((c) => c.visible)).toBe(true);
    expect(normalizeLogViewOptions({ compact: true, fontFamily: 'Consolas; color: red', fontSize: 99 })).toEqual({ compact: true, fontFamily: 'Consolas color red', fontSize: 32 });
    expect(normalizeLogViewOptions(undefined)).toEqual({ compact: false, fontFamily: '', fontSize: 12 });
  });

  it('decodes single-byte logs as Latin-1', () => {
    expect(decodeLogText(Buffer.from([0x47, 0x72, 0xfc, 0x65, 0x7a, 0x69]))).toBe('Grüezi');
    expect(decodeLogText(Buffer.from('Grüezi', 'utf8'))).toBe('Grüezi');
    expect(formatBytes(1536)).toBe('1.5 KB');
  });
});

describe('highlight rules', () => {
  it('keeps only valid rules', () => {
    const rules = sanitizeHighlightRules([
      { id: 'a', text: ' login ', color: '#f00', mode: 'line', enabled: true },
      { text: '(', regex: true, color: '#00ff00' },
      { text: '', color: '#000' },
      { text: 'x', color: 'red; background: url(x)', textColor: 'javascript:' },
      'nope',
    ]);
    expect(rules).toEqual([
      { id: 'a', text: 'login', color: '#f00', mode: 'line', enabled: true },
      { id: 'h1', text: 'x', color: '#cca700', mode: 'text', enabled: true },
    ]);
  });

  it('chooses a readable text colour', () => {
    expect(contrastingTextColor('#ffffff')).toBe('#000000');
    expect(contrastingTextColor('#000080')).toBe('#ffffff');
  });

  it('colours whole lines with the first matching line rule', () => {
    const entries = parseLog(LOG);
    const hl = new Highlighter([
      { id: '1', text: 'abl', color: '#f14c4c', mode: 'line', enabled: true },
      { id: '2', text: 'dbkey', color: '#3794ff', mode: 'line', enabled: true },
      { id: '3', text: 'broker', color: '#89d185', mode: 'line', enabled: false },
    ]);
    expect(hl.line(entries[2])?.color).toBe('#f14c4c'); // ABL rule first, though dbkey matches too
    expect(hl.line(entries[0])).toBeUndefined(); // disabled rule
  });

  it('marks text matches without overlaps, earlier rules first', () => {
    const hl = new Highlighter([
      { id: '1', text: 'shut', color: '#f14c4c', mode: 'text', enabled: true },
      { id: '2', text: 'S\\w+', regex: true, color: '#3794ff', mode: 'text', enabled: true },
    ]);
    expect(hl.ranges('Begin ABNORMAL shutdown, start').map((r) => [r.start, r.end, r.color])).toEqual([
      [15, 19, '#f14c4c'],
      [25, 30, '#3794ff'],
    ]);
    expect(hl.ranges('')).toEqual([]);
  });
});

describe('following a log file', () => {
  let dir: string;
  beforeEach(() => (dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dd-log-'))));
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));
  const line = (n: number, text = 'Login') => `[2026/09/03@14:25:${String(n % 60).padStart(2, '0')}.000+0200] P-1 T-1 I BROKER 0: (452) ${text} ${n}\n`;

  it('reads complete lines and then only what is appended', () => {
    const f = path.join(dir, 'db.lg');
    fs.writeFileSync(f, line(1) + line(2) + '[partial');
    const tail = new LogTail(f);
    expect(tail.load().map((e) => e.line)).toEqual([1, 2]);
    expect(tail.poll()).toEqual([]);
    fs.appendFileSync(f, ' line]\n' + line(4));
    expect((tail.poll() as { line: number }[]).map((e) => e.line)).toEqual([3, 4]);
  });

  it('asks for a reload when the file is truncated, recreated or created', () => {
    const f = path.join(dir, 'db.lg');
    const tail = new LogTail(f);
    expect(tail.load()).toEqual([]);
    fs.writeFileSync(f, line(1));
    expect(tail.poll()).toBe('reload');
    tail.load();
    fs.writeFileSync(f, ''); // truncated (prolog)
    expect(tail.poll()).toBe('reload');
    tail.load();
    fs.writeFileSync(f, line(1));
    tail.load();
    fs.rmSync(f);
    fs.writeFileSync(f, line(1) + line(2) + line(3)); // a new, longer file
    expect(tail.poll()).toBe('reload');
  });

  it('loads only the end of a large log, with exact line numbers', () => {
    const f = path.join(dir, 'big.lg');
    fs.writeFileSync(f, Array.from({ length: 100 }, (_, i) => line(i + 1)).join(''));
    const tail = new LogTail(f, 1000);
    const entries = tail.load();
    expect(tail.skippedBytes).toBeGreaterThan(0);
    expect(entries.at(-1)?.line).toBe(100);
    expect(entries[0].message).toBe(`Login ${entries[0].line}`);
  });
});

describe('log file of a database', () => {
  it('is the .lg beside the .db, for local databases only', () => {
    expect(connectOption('-db db/s2k -H localhost -S 20000 -s 50', 'S')).toBe('20000');
    expect(databaseLogPath({ platform: 'linux', connect: '-db db/s2k -1', rootDir: '/work/p' })).toBe('/work/p/db/s2k.lg');
    expect(databaseLogPath({ platform: 'linux', connect: '-db db\\s2k', rootDir: '/work/p' })).toBe('/work/p/db/s2k.lg');
    expect(databaseLogPath({ platform: 'win32', connect: '-db s2k -H localhost -S 1', rootDir: 'C:\\p', physicalName: 'D:\\dbs\\s2k.db' })).toBe('D:\\dbs\\s2k.lg');
    // OpenEdge reports a relative PDBNAME for a relative -db: it is relative to the project root, not to VS Code
    expect(databaseLogPath({ platform: 'win32', connect: '-db db\\s2k -1', rootDir: 'C:\\ws', physicalName: 'db\\s2k' })).toBe('C:\\ws\\db\\s2k.lg');
    expect(() => localDatabasePath({ platform: 'linux', connect: '-db s2k -H dbserver -S 1', rootDir: '/p' }, 'The database log')).toThrow(/The database log: dbserver is another machine/);
  });
});

describe('log viewer webview', () => {
  let sent: FromLog[];
  let view: LogView;
  const entries = parseLog(LOG);
  const page = (extra: Partial<Extract<ToLog, { type: 'page' }>> = {}): ToLog => ({ type: 'page', entries, start: 0, total: 5, filtered: 5, scrollToEnd: false, ...extra });

  beforeEach(() => {
    sent = [];
    document.body.innerHTML = '<div id="app"></div>';
    view = new LogView(document.getElementById('app')!, { postMessage: (m) => sent.push(m) });
    view.receive({ type: 'init', columns: normalizeLogColumns(undefined), view: normalizeLogViewOptions(undefined), rules: [], follow: true });
  });
  afterEach(() => vi.useRealTimers());

  const rows = () => [...document.querySelectorAll<HTMLElement>('#logRows .log-row')];

  it('shows the entries with their level', () => {
    view.receive(page());
    expect(rows()).toHaveLength(5);
    expect(rows()[2].classList.contains('level-error')).toBe(true);
    expect(rows()[1].textContent).toContain('(5408)');
    expect(document.getElementById('logCount')?.textContent).toBe('5 entries');
  });

  it('highlights matched text and lines with DOM nodes (no markup from the log)', () => {
    view.receive({ type: 'rules', rules: [{ id: '1', text: 'dbkey', color: '#3794ff', mode: 'text', enabled: true }, { id: '2', text: 'warning', color: '#cca700', mode: 'line', enabled: true }] });
    view.receive(page({ entries: [...entries, parseLogLine('[2026/09/03@14:25:31.000+0200] P-1 T-1 I ABL 1: (1) <img src=x onerror=alert(1)> dbkey', 9)] }));
    const hl = rows()[2].querySelector('.hl') as HTMLElement;
    expect(hl.textContent).toBe('dbkey');
    expect(hl.style.background).toBeTruthy();
    expect(rows()[1].style.background).toBeTruthy(); // whole line
    expect(document.querySelector('#logRows img')).toBeNull();
    expect(rows()[5].textContent).toContain('<img src=x');
  });

  it('sends the filters, debounces the search, and checks a regex before sending it', () => {
    vi.useFakeTimers();
    const level = document.getElementById('filterLevel') as HTMLSelectElement;
    level.value = 'error';
    level.dispatchEvent(new Event('change'));
    expect(sent.at(-1)).toEqual({ type: 'filter', filters: { level: 'error', searchRegex: false } });
    const search = document.getElementById('filterSearch') as HTMLInputElement;
    const regex = document.getElementById('filterRegex') as HTMLInputElement;
    regex.checked = true;
    search.value = '(';
    search.dispatchEvent(new Event('input'));
    vi.advanceTimersByTime(300);
    expect(search.classList.contains('invalid')).toBe(true);
    expect(sent.filter((m) => m.type === 'filter')).toHaveLength(1);
    search.value = 'dbkey|abnormal';
    search.dispatchEvent(new Event('input'));
    vi.advanceTimersByTime(300);
    expect(sent.at(-1)).toEqual({ type: 'filter', filters: { level: 'error', searchText: 'dbkey|abnormal', searchRegex: true } });
  });

  it('filters by a message number when it is clicked, and shows the details of a row', () => {
    view.receive(page());
    (rows()[2].querySelector('.msgnum') as HTMLElement).click();
    expect(sent.at(-1)).toMatchObject({ type: 'filter', filters: { messageNumber: '1124' } });
    rows()[0].click();
    expect((document.getElementById('logDetail') as HTMLElement).hidden).toBe(false);
    expect(document.getElementById('logDetail')?.textContent).toContain('Line 1');
    rows()[0].dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    expect(sent.at(-1)).toEqual({ type: 'openInEditor', line: 1 });
  });

  it('follows new entries, or counts them in a badge when not following', () => {
    view.receive(page());
    view.receive({ type: 'appended', total: 6, filtered: 6, added: 1 });
    expect(sent.at(-1)).toEqual({ type: 'page', start: 0 });
    view.setFollow(false, false);
    expect(sent.at(-1)).toEqual({ type: 'follow', follow: false });
    view.receive({ type: 'appended', total: 8, filtered: 8, added: 2 });
    const badge = document.getElementById('newBadge') as HTMLButtonElement;
    expect(badge.hidden).toBe(false);
    expect(badge.textContent).toBe('2 new ↓');
    badge.click();
    expect(view.follow).toBe(true);
    expect(badge.hidden).toBe(true);
  });

  it('edits the highlight rules and saves only the complete ones', () => {
    (document.getElementById('highlights') as HTMLButtonElement).click();
    (document.getElementById('addRule') as HTMLButtonElement).click();
    (document.getElementById('addRule') as HTMLButtonElement).click();
    const text = document.querySelector<HTMLInputElement>('#logHighlights .rule-text')!;
    text.value = 'shutdown';
    text.dispatchEvent(new Event('input'));
    (document.getElementById('saveRules') as HTMLButtonElement).click();
    const saved = sent.at(-1) as Extract<FromLog, { type: 'saveRules' }>;
    expect(saved.type).toBe('saveRules');
    expect(saved.rules.map((r) => r.text)).toEqual(['shutdown']);
  });

  it('disables Save while a regex rule is invalid', () => {
    (document.getElementById('highlights') as HTMLButtonElement).click();
    (document.getElementById('addRule') as HTMLButtonElement).click();
    const regex = document.querySelector<HTMLInputElement>('#logHighlights .rule input[aria-label="Regex"]')!;
    regex.checked = true;
    regex.dispatchEvent(new Event('change'));
    const text = document.querySelector<HTMLInputElement>('#logHighlights .rule-text')!;
    text.value = '[';
    text.dispatchEvent(new Event('input'));
    expect((document.getElementById('saveRules') as HTMLButtonElement).disabled).toBe(true);
  });

  it('hides a column and remembers the layout', () => {
    view.receive(page());
    (document.getElementById('columnsBtn') as HTMLButtonElement).click();
    const pid = document.querySelector<HTMLInputElement>('#logColumns li[data-col="pid"] input')!;
    pid.checked = false;
    pid.dispatchEvent(new Event('change'));
    const saved = sent.at(-1) as Extract<FromLog, { type: 'saveColumns' }>;
    expect(saved.columns.find((c) => c.id === 'pid')?.visible).toBe(false);
    expect([...document.querySelectorAll('#logHeader [data-col]')].map((e) => (e as HTMLElement).dataset.col)).not.toContain('pid');
  });
});
