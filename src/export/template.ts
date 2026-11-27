/**
 * Dump file name template (DataDigger DumpFileTemplate):
 *   <DB> <TABLE> <DUMPNAME> <EXT> <ACTION> <USERID> <TIMESTAMP> <DATE> <TIME>
 *   <YEAR> <MONTH> <DAY> <HH> <MM> <SS> <WEEKDAY> <DAYNAME> and ${env:NAME}
 */
export interface TemplateValues {
  db: string;
  table: string;
  dumpName?: string;
  ext: string;
  action?: string;
  userId?: string;
  now?: Date;
  env?: Record<string, string | undefined>;
}

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

export function expandTemplate(template: string, v: TemplateValues): string {
  const d = v.now ?? new Date();
  const p = (n: number) => String(n).padStart(2, '0');
  const tags: Record<string, string> = {
    DB: v.db,
    TABLE: v.table,
    DUMPNAME: v.dumpName || v.table.toLowerCase(),
    EXT: v.ext,
    ACTION: v.action ?? 'dump',
    USERID: v.userId ?? '',
    YEAR: String(d.getFullYear()),
    MONTH: p(d.getMonth() + 1),
    DAY: p(d.getDate()),
    HH: p(d.getHours()),
    MM: p(d.getMinutes()),
    SS: p(d.getSeconds()),
    DATE: `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}`,
    TIME: `${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`,
    TIMESTAMP: `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`,
    WEEKDAY: String(d.getDay() === 0 ? 7 : d.getDay()),
    DAYNAME: DAYS[d.getDay()],
  };
  const env = v.env ?? process.env;
  return template
    .replace(/<([A-Z]+)>/gi, (m, tag: string) => tags[tag.toUpperCase()] ?? m)
    .replace(/\$\{env:([^}]+)\}/g, (_, name: string) => env[name] ?? '');
}

/** File name safe for every OS (keeps path separators of the template) */
export function sanitizePath(p: string): string {
  return p.replace(/[<>:"|?*\u0000-\u001F]/g, (c, i) => (c === ':' && i === 1 ? c : '_'));
}
