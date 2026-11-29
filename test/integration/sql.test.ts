import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { resolveJava, sqlClassPath } from '../../src/sql/javaRuntime';
import { ISOLATION_LEVELS, SqlEngine, SqlError, SqlRowsResult } from '../../src/sql/sqlEngine';
import { sqlTarget } from '../../src/sql/sqlTarget';
import { QPLAN_SQL, parameters, updateStatisticsSql } from '../../src/sql/statements';
import { MemoryLogger } from '../../src/util/logger';
import { repoRoot } from '../support/oe';
import { TestServer, dlc, startTestServer } from './fixture';

const java = dlc
  ? (() => {
      try {
        return resolveJava({ platform: process.platform, env: process.env, dlc, exists: fs.existsSync, readFile: (f) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : undefined) });
      } catch {
        return undefined;
      }
    })()
  : undefined;

describe.skipIf(!dlc || !java)('SQL engine (JDBC) against a SQL broker', () => {
  let server: TestServer;
  let engine: SqlEngine;
  const classPath = () => sqlClassPath(path.join(repoRoot, 'java', 'sql-helper.jar'), dlc!, process.platform);
  const open = async (extra: Record<string, unknown> = {}) => {
    const e = new SqlEngine({ java: java!.java, classPath: classPath(), logger: new MemoryLogger(), label: 'test' });
    const target = sqlTarget('s2k', `-db ${server.db} -H localhost -S ${server.port}`);
    await e.connect({ url: target.url, user: os.userInfo().username, password: '', schema: 'PUB', isolation: ISOLATION_LEVELS['READ COMMITTED'], ...extra });
    return e;
  };

  beforeAll(async () => {
    server = await startTestServer('integration-sql');
    engine = await open();
  }, 180_000);

  afterAll(async () => {
    await engine?.stop();
    await server?.stop();
  }, 180_000);

  it('runs on the Java of the runtime and connects with the OpenEdge JDBC driver', async () => {
    const hello = await engine.hello();
    expect(hello.javaVersion).toMatch(/^(1\.8|\d{2})/);
  });

  it('selects rows with their column types (unqualified names are PUB tables) and pages through them', async () => {
    const r = (await engine.execute('SELECT "CustNum", "Name", "Balance" FROM "Customer" ORDER BY "CustNum"', { maxRows: 50 })) as SqlRowsResult;
    expect(r.kind).toBe('rows');
    expect(r.columns.map((c) => [c.name, c.numeric])).toEqual([
      ['CustNum', true],
      ['Name', false],
      ['Balance', true],
    ]);
    expect(r.rows).toHaveLength(50);
    expect(typeof r.rows[0][0]).toBe('number');
    // decimals keep their precision: as text
    expect(r.rows[0][2]).toMatch(/^\d+\.\d\d$/);
    expect(r.more).toBe(true);
    const page = await engine.fetch(r.cursor!, 2000);
    expect(r.rows.length + page.rows.length).toBe(1117);
    expect(page.more).toBe(false);
  });

  it('binds :name parameters', async () => {
    const p = parameters('SELECT "Name" FROM PUB."Customer" WHERE "Country" = :country AND "CustNum" < :max ORDER BY "CustNum"');
    const r = (await engine.execute(p.sql, { params: ['USA', 1e9] })) as SqlRowsResult;
    expect(r.rows.length).toBeGreaterThan(0);
    const none = (await engine.execute(p.sql, { params: ['Nowhere', 1e9] })) as SqlRowsResult;
    expect(none.rows).toEqual([]);
  });

  it('updates in a transaction and rolls it back', async () => {
    const first = ((await engine.execute('SELECT MIN("CustNum") FROM PUB."Customer"')) as SqlRowsResult).rows[0][0];
    await engine.setAutoCommit(false);
    const before = ((await engine.execute(`SELECT "Name" FROM PUB."Customer" WHERE "CustNum" = ${first}`)) as SqlRowsResult).rows[0]?.[0];
    const u = await engine.execute(`UPDATE PUB."Customer" SET "Name" = 'SQL test' WHERE "CustNum" = ${first}`);
    expect(u).toMatchObject({ kind: 'count', count: 1, autoCommit: false });
    expect(((await engine.execute(`SELECT "Name" FROM PUB."Customer" WHERE "CustNum" = ${first}`)) as SqlRowsResult).rows[0][0]).toBe('SQL test');
    await engine.rollback();
    expect(((await engine.execute(`SELECT "Name" FROM PUB."Customer" WHERE "CustNum" = ${first}`)) as SqlRowsResult).rows[0]?.[0]).toBe(before);
    await engine.setAutoCommit(true);
  });

  it('reports SQL errors with the SQLSTATE and without the driver prefixes', async () => {
    const e = await engine.execute('SELECT * FROM PUB."NoSuchTable"').catch((x: unknown) => x);
    expect(e).toBeInstanceOf(SqlError);
    expect((e as SqlError).message).toMatch(/^Table\/view\/synonym? ?.*NOSUCHTABLE|cannot be found/i);
    expect((e as SqlError).message).not.toMatch(/DataDirect/);
    expect((e as SqlError).sqlState).toBe('42S02');
  });

  it('refuses statements that change data on a read-only connection', async () => {
    const ro = await open({ readOnly: true });
    try {
      await expect(ro.execute(`DELETE FROM PUB."Customer"`)).rejects.toThrow(/Read-only connection/);
      const r = (await ro.execute('SELECT COUNT(*) FROM PUB."Customer"')) as SqlRowsResult;
      expect(Number(r.rows[0][0])).toBe(1117);
    } finally {
      await ro.stop();
    }
  });

  it('cancels a long statement', async () => {
    // a cross join big enough to run for a while
    const run = engine.execute('SELECT COUNT(*) FROM PUB."OrderLine" a, PUB."OrderLine" b, PUB."Customer" c');
    await new Promise((r) => setTimeout(r, 1000));
    expect(await engine.cancel()).toBe(true);
    await expect(run).rejects.toThrow();
    // the connection is still usable
    const r = (await engine.execute('SELECT COUNT(*) FROM PUB."Item"')) as SqlRowsResult;
    expect(Number(r.rows[0][0])).toBeGreaterThan(0);
  }, 60_000);

  it('reads the query plan of the last statement (_Sql_Qplan)', async () => {
    await engine.execute('SELECT "Name" FROM PUB."Customer" WHERE "CustNum" > 10');
    const plan = (await engine.execute(QPLAN_SQL)) as SqlRowsResult;
    expect(plan.rows.length).toBeGreaterThan(0);
    expect(plan.rows.map((r) => r[0]).join('\n')).toMatch(/Customer/i);
  });

  it('updates the SQL statistics of a table', async () => {
    const r = await engine.execute(updateStatisticsSql('Customer'));
    expect(r.kind).toBe('count');
  });

  it('explains a broker that does not listen', async () => {
    const e = new SqlEngine({ java: java!.java, classPath: classPath() });
    try {
      await expect(e.connect({ url: `jdbc:datadirect:openedge://localhost:${server.port + 1};databaseName=s2k`, user: 'x' })).rejects.toThrow(/connect|refused|network|socket/i);
    } finally {
      await e.stop();
    }
  });
});
