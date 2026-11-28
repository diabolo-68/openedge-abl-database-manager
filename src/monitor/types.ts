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
}
