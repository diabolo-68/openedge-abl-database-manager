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
  /** activity per client connection since it connected; only with the "userActivity" section */
  userActivity?: UserActivity[];
  /** drill-down: per connection and table (the connections of drillUsers, or the connections of drillTable) */
  userTables?: UserTableActivity[];
  /** key of the drill-down asked for (set by the extension, see drillKey) */
  drill?: string;
}

/** One client connection (SELF / REMC) and its counters since it connected */
export interface UserActivity {
  usr: number;
  name: string;
  type: string;
  clientType: string | null;
  ip: string | null;
  device: string | null;
  pid: number | null;
  loginTime: string | null;
  /** set by the application (_MyConnection._MyConn-UserMisc), e.g. the end user behind an AppServer agent */
  userMisc: string | null;
  /** the monitor's own connection */
  self: boolean;
  reads: number;
  creates: number;
  updates: number;
  deletes: number;
  /** logical block accesses, disk reads and writes (_UserIO) */
  dbAccess: number | null;
  dbReads: number | null;
  dbWrites: number | null;
  /** snapshots (only with snapshots: true): locks held now, oldest open transaction in seconds */
  locks?: number;
  transaction?: number;
}

export interface UserTableActivity {
  usr: number;
  num: number;
  name: string;
  reads: number;
  creates: number;
  updates: number;
  deletes: number;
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
