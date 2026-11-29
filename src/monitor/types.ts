/** A sample of monitor.sample (abl/dd/monitor.p) */
export interface MonitorSample {
  time: string;
  db: string;
  /** cumulative counters since the database started */
  counters: Record<string, number>;
  status: {
    startTime?: string;
    blockSize?: number;
    totalBlocks?: number;
    emptyBlocks?: number;
    freeBlocks?: number;
    hiWater?: number;
    biSize?: number;
    biClusterSize?: number;
    numLocks?: number;
    mostLocks?: number;
    lockTableSize?: number;
    codepage?: string;
    totalBuffers?: number;
    usedBuffers?: number;
    modifiedBuffers?: number;
    users?: number;
    openTransactions?: number;
    [k: string]: unknown;
  };
  users?: { usr: number; name: string; type: string; device: string; loginTime: string; pid: number; clientType: string; ip: string; wait: string; transactions: number }[];
  transactions?: { id: number; usr: number; state: string; startTime: string; duration: number }[];
  locks?: { usr: number; name: string; table: number; tableName?: string; recid: number; type: string; flags: string }[];
  /** variable: the area has a variable extent, so it grows and is never full */
  areas?: { num: number; name: string; totalBlocks: number; hiWater: number; extents: number; freeBlocks: number; type: string; variable?: boolean }[];
  params?: { name: string; value: string; description: string; isDefault: boolean }[];
  /** record activity per table since the database started (_TableStat); only with the "tables" section */
  tables?: TableActivity[];
  /** which user tables _TableStat covers (-basetable, -tablerangesize) */
  tableRange?: TableRange;
}

export interface TableActivity {
  num: number;
  name: string;
  reads: number | null;
  creates: number | null;
  updates: number | null;
  deletes: number | null;
}

export interface TableRange {
  base: number;
  size: number;
  userTables: number;
  /** highest user table number */
  highest: number;
  untrackedCount: number;
  /** names of the first 100 user tables outside the range */
  untracked: string[];
}
