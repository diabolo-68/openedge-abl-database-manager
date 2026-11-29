/**
 * Where the SQL engine connects: the SQL broker of a database (host, port, database name) from its ABL connect
 * string, or from ablDbManager.sql.connections. Pure (unit tested).
 */
import { connectOption } from '../config/localDatabase';

export interface SqlConnectionSetting {
  host?: string;
  port?: number | string;
  databaseName?: string;
  /** default user ID for SQL (else the stored credentials, else the operating system user) */
  user?: string;
}

export interface SqlTarget {
  host: string;
  port: number;
  databaseName: string;
  url: string;
}

export const SQL_CONNECTIONS_SETTING = 'ablDbManager.sql.connections';

/** The entry of ablDbManager.sql.connections for a database (case-insensitive name) */
export function connectionSetting(all: Record<string, SqlConnectionSetting> | undefined, db: string): SqlConnectionSetting | undefined {
  if (!all) return undefined;
  const key = Object.keys(all).find((k) => k.toLowerCase() === db.toLowerCase());
  return key ? all[key] : undefined;
}

export function jdbcUrl(host: string, port: number, databaseName: string): string {
  return `jdbc:datadirect:openedge://${host}:${port};databaseName=${databaseName}`;
}

/** Physical database name of -db: the file name without folder and .db */
export function databaseNameOf(dbPath: string): string {
  return dbPath.replace(/\\/g, '/').split('/').pop()!.replace(/\.db$/i, '');
}

export function sqlTarget(name: string, connect: string, setting?: SqlConnectionSetting): SqlTarget {
  const portText = setting?.port !== undefined && setting.port !== '' ? String(setting.port) : connectOption(connect, 'S');
  const host = setting?.host || connectOption(connect, 'H') || 'localhost';
  const db = setting?.databaseName || (connectOption(connect, 'db') ? databaseNameOf(connectOption(connect, 'db')!) : name);
  if (!portText) {
    const why = /(^|\s)-1(\s|$)/.test(connect) ? 'a single-user (-1) connection' : 'a shared-memory connection (no -S)';
    throw new Error(
      `SQL needs a database server: ${name} is ${why}. Start the database with a SQL broker (proserve ${db} -S <port>, -ServerType SQL or BOTH) and connect with -H / -S, or set its port in ${SQL_CONNECTIONS_SETTING}.`,
    );
  }
  const port = Number(portText);
  if (!Number.isInteger(port) || port <= 0 || port > 65535) {
    throw new Error(`SQL needs a port number: ${name} uses the service name "${portText}". Set its SQL port in ${SQL_CONNECTIONS_SETTING}.`);
  }
  return { host, port, databaseName: db, url: jdbcUrl(host, port, db) };
}

export interface SqlExplorerPlan {
  executable: string;
  args: string[];
}

/**
 * The character SQL Explorer (sqlexp -char) of the runtime on the SQL broker of a database, in a terminal. The password
 * is never put on the command line (visible to other processes): sqlexp asks for it.
 */
export function planSqlExplorer(o: { platform: NodeJS.Platform; dlc: string; target: SqlTarget; user: string; term?: string }): SqlExplorerPlan {
  const sep = o.platform === 'win32' ? '\\' : '/';
  const program = `${o.dlc.replace(/[\\/]+$/, '')}${sep}bin${sep}${o.platform === 'win32' ? 'sqlexp.bat' : 'sqlexp'}`;
  const args = ['-char', '-db', o.target.databaseName, '-H', o.target.host, '-S', String(o.target.port), '-user', o.user];
  // Linux / Unix: a TERM that $DLC/protermcap knows (VS Code sets xterm-256color)
  if (o.platform !== 'win32') return { executable: '/usr/bin/env', args: [`TERM=${o.term || 'xterm'}`, program, ...args] };
  return { executable: program, args };
}
