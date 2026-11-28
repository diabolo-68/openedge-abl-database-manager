// @vitest-environment jsdom
import * as fs from 'node:fs';
import * as path from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { parseDbanalysRecordSummary, parseDbanalysSize } from '../../src/dbadmin/dbanalys';
import type { FromDbanalys, ToDbanalys } from '../../src/dbadmin/dbanalysPanel';
import { DbanalysView } from '../../webview/dbanalysView';
import { repoRoot } from '../support/oe';

/** The record block summary of a real `proutil sports2020 -C dbanalys` (OpenEdge 12.8) */
const REPORT = fs.readFileSync(path.join(repoRoot, 'test', 'fixtures', 'dbanalys', 'sports2020-record-summary-12.8.txt'), 'utf8');

describe('dbanalys report', () => {
  it('converts the sizes of the report', () => {
    expect(parseDbanalysSize('530.0B')).toBe(530);
    expect(parseDbanalysSize('147.1K')).toBe(Math.round(147.1 * 1024));
    expect(parseDbanalysSize('2.5M')).toBe(Math.round(2.5 * 1024 * 1024));
    expect(parseDbanalysSize('n/a')).toBe(0);
  });

  it('reads the tables of every area, including the OpenEdge 12 "SHARED TABLES" sections', () => {
    const rows = parseDbanalysRecordSummary(REPORT);
    expect(rows).toHaveLength(103); // the PUB. lines of the LOB summary that follows are not record rows
    expect(rows.find((r) => r.table === 'Customer')).toEqual({
      area: 'Data Area',
      table: 'Customer',
      records: 1117,
      size: '147.1K',
      sizeBytes: Math.round(147.1 * 1024),
      minRecord: 98,
      maxRecord: 226,
      meanRecord: 134,
      fragments: 1117,
      fragmentFactor: 1,
      scatterFactor: 1,
    });
    expect(rows.find((r) => r.table === '_Field')).toMatchObject({ area: 'Schema Area', records: 2320, scatterFactor: 3.4 });
    expect(new Set(rows.map((r) => r.area))).toEqual(new Set(['Control Area', 'Schema Area', 'Data Area']));
    // subtotals and the other summaries are not tables
    expect(rows.some((r) => /total/i.test(r.table))).toBe(false);
  });

  it('ignores reports without a record summary', () => {
    expect(parseDbanalysRecordSummary('INDEX BLOCK SUMMARY\nPUB.Customer 1 2.0K 1 1 1 1 1.0 1.0\n')).toEqual([]);
  });
});

describe('dbanalys webview', () => {
  let sent: FromDbanalys[];
  let view: DbanalysView;
  const report: ToDbanalys = { type: 'report', db: 's2k', dbPath: '/db/s2k', rows: parseDbanalysRecordSummary(REPORT), raw: REPORT, time: 'now' };
  const tables = () => [...document.querySelectorAll<HTMLElement>('#dbaTable tbody tr')].map((r) => r.dataset.table);

  beforeEach(() => {
    sent = [];
    document.body.innerHTML = '<div id="app"></div>';
    view = new DbanalysView(document.getElementById('app')!, { postMessage: (m) => sent.push(m) });
    view.receive(report);
  });

  it('lists the tables, biggest first, with a summary and the raw report', () => {
    expect(tables()).toHaveLength(103);
    expect(tables()[0]).toBe('_Field'); // 682.0K
    expect(document.querySelector('.muted')?.textContent).toMatch(/^103 tables · [\d,.']+ records · \d+ with a factor above 1.5/);
    expect(document.querySelector('pre.raw')?.textContent).toContain('RECORD BLOCK SUMMARY');
  });

  it('sorts by a column and filters tables or areas', () => {
    (document.querySelector('th[data-key="table"]') as HTMLElement).click();
    expect(tables()[0]).toBe('_Area'); // text column: ascending first
    (document.querySelector('th[data-key="table"]') as HTMLElement).click();
    expect(document.querySelector('th[data-key="table"]')?.getAttribute('aria-sort')).toBe('descending');
    const filter = document.getElementById('dbaFilter') as HTMLInputElement;
    filter.value = 'order';
    filter.dispatchEvent(new Event('input'));
    expect(tables().sort()).toEqual(['Order', 'OrderLine', 'PurchaseOrder']);
    filter.value = 'control';
    filter.dispatchEvent(new Event('input'));
    expect(tables().sort()).toEqual(['_Area', '_AreaExtent']);
  });

  it('marks high scatter / fragment factors', () => {
    const field = document.querySelector('#dbaTable tr[data-table="_Field"]')!;
    expect([...field.querySelectorAll('td.high')].map((c) => c.textContent)).toEqual(['3.4']);
  });

  it('asks for a new analysis', () => {
    (document.getElementById('rerun') as HTMLButtonElement).click();
    expect(sent).toEqual([{ type: 'rerun' }]);
  });
});
