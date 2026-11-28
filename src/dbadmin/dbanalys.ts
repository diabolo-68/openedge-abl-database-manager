/**
 * `proutil <db> -C dbanalys`: the record block summary as table rows. Pure (unit tested on a real OpenEdge 12.8 report).
 * Ported from the OpenEdge ABL - Project Manager (same author, MIT), with the 12.x "SHARED TABLES" sections.
 */

export interface DbanalysRow {
  readonly area: string;
  readonly table: string;
  readonly records: number;
  /** as written in the report, e.g. 147.1K */
  readonly size: string;
  readonly sizeBytes: number;
  readonly minRecord: number;
  readonly maxRecord: number;
  readonly meanRecord: number;
  readonly fragments: number;
  readonly fragmentFactor: number;
  readonly scatterFactor: number;
}

/** 243.1K → bytes */
export function parseDbanalysSize(size: string): number {
  const m = /^([\d.]+)([BKMGT]?)$/i.exec(size.trim());
  if (!m) return 0;
  const exponent = Math.max(['B', 'K', 'M', 'G', 'T'].indexOf((m[2] || 'B').toUpperCase()), 0);
  return Math.round(Number(m[1]) * 1024 ** exponent);
}

const ROW = /^\s*(\S+)\s+(\d+)\s+([\d.]+[BKMGT]?)\s+(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s+([\d.]+)\s+([\d.]+)\s*$/i;

/**
 * Rows of the RECORD BLOCK SUMMARY sections. Since OpenEdge 11 an area has sub-sections ("FOR SHARED TABLES",
 * tenants, partitions) that belong to it; the index, LOB and chain summaries end the record summary.
 */
export function parseDbanalysRecordSummary(report: string): DbanalysRow[] {
  const rows: DbanalysRow[] = [];
  let area: string | undefined;
  for (const line of report.split(/\r?\n/)) {
    const areaHeader = /^RECORD BLOCK SUMMARY FOR AREA "([^"]+)"/i.exec(line);
    if (areaHeader) {
      area = areaHeader[1];
      continue;
    }
    // a sub-section of the current area
    if (/^RECORD BLOCK SUMMARY FOR (SHARED TABLES|TENANT|PARTITION|GROUP)/i.test(line)) continue;
    // any other summary (index, LOB, chain, "Summary for AREA", totals) ends the area
    if (/^\S.*SUMMARY/i.test(line)) {
      area = undefined;
      continue;
    }
    if (!area) continue;
    const m = ROW.exec(line);
    if (!m || /^(Subtotals|Totals):?$/i.test(m[1])) continue;
    rows.push({
      area,
      table: m[1].replace(/^PUB\./i, ''),
      records: Number(m[2]),
      size: m[3],
      sizeBytes: parseDbanalysSize(m[3]),
      minRecord: Number(m[4]),
      maxRecord: Number(m[5]),
      meanRecord: Number(m[6]),
      fragments: Number(m[7]),
      fragmentFactor: Number(m[8]),
      scatterFactor: Number(m[9]),
    });
  }
  return rows;
}

/** Factors above this are worth a dump / load or a reorganisation */
export const HIGH_FACTOR = 1.5;
