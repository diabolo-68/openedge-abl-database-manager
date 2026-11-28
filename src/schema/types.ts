export interface TableInfo {
  name: string;
  label: string;
  description: string;
  dumpName: string;
  hidden: boolean;
  frozen: boolean;
  number: number;
  system: boolean;
  vst: boolean;
  /** PUB, or SYSPROGRESS for the SQL catalog */
  owner?: string;
  lastChange?: number;
}

export interface FieldInfo {
  name: string;
  type: string;
  format: string;
  label: string;
  columnLabel: string;
  extent: number;
  mandatory: boolean;
  initial: string;
  order: number;
  decimals?: number;
  description: string;
  help: string;
  caseSensitive: boolean;
  sqlWidth?: number;
}

export interface IndexField {
  name: string;
  descending: boolean;
  abbreviate: boolean;
}

export interface IndexInfo {
  name: string;
  primary: boolean;
  unique: boolean;
  active: boolean;
  word: boolean;
  description: string;
  fields: IndexField[];
}

export interface SequenceInfo {
  name: string;
  initial: number;
  increment: number;
  min: number;
  max: number | null;
  cycle: boolean;
  current: number | null;
}

export interface TenantInfo {
  multiTenant: boolean;
  effective: string | null;
  tenants: { name: string; id: number; type: string }[];
}
