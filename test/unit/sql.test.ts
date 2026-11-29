import * as fs from 'node:fs';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import { expandEnv, javaPropertiesHome, resolveJava, sqlClassPath } from '../../src/sql/javaRuntime';
import { connectionSetting, databaseNameOf, sqlTarget } from '../../src/sql/sqlTarget';
import {
  blankComments,
  cleanSqlError,
  headerDatabase,
  isReadOnlyStatement,
  parameterNames,
  parameterValue,
  parameters,
  selectStatement,
  splitStatements,
  sqlErrorHint,
  statementAt,
  statementKind,
} from '../../src/sql/statements';

describe('Java of the SQL engine', () => {
  const files = (map: Record<string, string>) => ({
    exists: (f: string) => f.replace(/\\/g, '/') in map,
    readFile: (f: string) => map[f.replace(/\\/g, '/')],
  });

  it('takes the setting first, with ${env:VAR}', () => {
    const fs1 = files({ 'C:/MyJava/bin/java.exe': '', 'C:/Other/bin/java.exe': '' });
    expect(resolveJava({ platform: 'win32', setting: '${env:MY_JAVA}', env: { MY_JAVA: 'C:/MyJava', JAVA_HOME: 'C:/Other' }, dlc: 'C:/dlc', ...fs1 })).toEqual({
      javaHome: 'C:/MyJava',
      java: 'C:\\MyJava\\bin\\java.exe',
      source: 'setting',
    });
  });

  it('refuses a setting that points to no Java instead of silently taking another one', () => {
    expect(() => resolveJava({ platform: 'linux', setting: '/opt/none', env: { JAVA_HOME: '/opt/jdk' }, ...files({ '/opt/jdk/bin/java': '' }) })).toThrow(
      /ablDbManager\.sql\.javaHome is \/opt\/none, but \/opt\/none\/bin\/java does not exist/,
    );
  });

  it('then JAVA_HOME, then the java.properties of OpenEdge 12, then $DLC/jdk (OpenEdge 11)', () => {
    const all = files({
      '/env/bin/java': '',
      '/usr/dlc/properties/java.properties': '# OpenEdge\nJAVA_HOME=/opt/jdk17\n',
      '/opt/jdk17/bin/java': '',
      '/usr/dlc/jdk/bin/java': '',
    });
    expect(resolveJava({ platform: 'linux', env: { JAVA_HOME: '/env' }, dlc: '/usr/dlc', ...all }).source).toBe('JAVA_HOME');
    expect(resolveJava({ platform: 'linux', env: {}, dlc: '/usr/dlc', ...all })).toMatchObject({ javaHome: '/opt/jdk17', source: 'java.properties' });
    expect(resolveJava({ platform: 'linux', env: {}, dlc: '/usr/dlc', ...files({ '/usr/dlc/jdk/bin/java': '' }) })).toMatchObject({ javaHome: '/usr/dlc/jdk', source: 'DLC/jdk' });
    // a JAVA_HOME without java is skipped
    expect(resolveJava({ platform: 'linux', env: { JAVA_HOME: '/gone' }, dlc: '/usr/dlc', ...all }).source).toBe('java.properties');
  });

  it('says how to fix a missing Java', () => {
    expect(() => resolveJava({ platform: 'linux', env: {}, dlc: '/usr/dlc', ...files({}) })).toThrow(/No Java found .*Set ablDbManager\.sql\.javaHome/);
  });

  it('reads JAVA_HOME from java.properties', () => {
    expect(javaPropertiesHome('#x\nJAVA_HOME=C:/JDK17\n')).toBe('C:/JDK17');
    expect(javaPropertiesHome('JAVA_HOME = C\\:\\\\Java\\\\jdk\n')).toBe('C:\\Java\\jdk');
    expect(javaPropertiesHome('# JAVA_HOME=/x\nOTHER=1')).toBeUndefined();
    expect(expandEnv('${env:A}/b${env:NONE}', { A: '/a' })).toBe('/a/b');
  });

  it('puts the helper and the OpenEdge JDBC driver on the class path', () => {
    expect(sqlClassPath('/ext/java/sql-helper.jar', '/usr/dlc', 'linux')).toBe('/ext/java/sql-helper.jar:/usr/dlc/java/openedge.jar');
    expect(sqlClassPath('C:\\ext\\sql-helper.jar', 'C:\\dlc', 'win32')).toBe('C:\\ext\\sql-helper.jar;C:\\dlc\\java\\openedge.jar');
  });
});

describe('SQL broker of a database', () => {
  it('builds the JDBC URL from -H / -S / -db', () => {
    expect(sqlTarget('s2k', '-db C:/work/db/sports.db -H dbhost -S 20931')).toEqual({
      host: 'dbhost',
      port: 20931,
      databaseName: 'sports',
      url: 'jdbc:datadirect:openedge://dbhost:20931;databaseName=sports',
    });
    expect(sqlTarget('s2k', '-db s2k -S 5000').host).toBe('localhost');
    expect(databaseNameOf('db\\s2k.db')).toBe('s2k');
  });

  it('takes host, port and database name from ablDbManager.sql.connections', () => {
    const setting = connectionSetting({ S2K: { port: 6000, host: 'sqlhost' } }, 's2k');
    expect(sqlTarget('s2k', '-db s2k -1', setting).url).toBe('jdbc:datadirect:openedge://sqlhost:6000;databaseName=s2k');
    expect(connectionSetting(undefined, 's2k')).toBeUndefined();
  });

  it('explains why a connection cannot use SQL', () => {
    expect(() => sqlTarget('s2k', '-db db/s2k -1')).toThrow(/SQL needs a database server: s2k is a single-user \(-1\) connection/);
    expect(() => sqlTarget('s2k', '-db db/s2k')).toThrow(/shared-memory connection \(no -S\).*ablDbManager\.sql\.connections/);
    expect(() => sqlTarget('s2k', '-db s2k -H h -S sportssv')).toThrow(/service name "sportssv"/);
  });
});

describe('SQL statements', () => {
  const script = `-- @db s2k
SELECT 'a;b' AS "x;y" FROM PUB."Customer"; -- comment; with ;
/* block ; */ UPDATE PUB."Item" SET "Price" = 1 WHERE "ItemNum" = 1 ;

SELECT 1 FROM PUB."Item"`;

  it('splits a script on ; outside strings, identifiers and comments', () => {
    const s = splitStatements(script);
    expect(s.map((x) => x.text)).toEqual([
      `-- @db s2k\nSELECT 'a;b' AS "x;y" FROM PUB."Customer"`,
      `-- comment; with ;\n/* block ; */ UPDATE PUB."Item" SET "Price" = 1 WHERE "ItemNum" = 1`,
      'SELECT 1 FROM PUB."Item"',
    ]);
    for (const x of s) expect(script.slice(x.start, x.end)).toBe(x.text);
    expect(splitStatements(' ; -- only a comment\n;')).toEqual([]);
  });

  it('finds the statement under the cursor', () => {
    const at = (needle: string) => statementAt(script, script.indexOf(needle))!.text;
    expect(at('PUB."Customer"')).toMatch(/^-- @db s2k\nSELECT/);
    expect(at('UPDATE')).toMatch(/UPDATE/);
    expect(statementAt(script, script.length)!.text).toBe('SELECT 1 FROM PUB."Item"');
    // right after a ; : the statement before it
    expect(statementAt(script, script.indexOf('1 ;') + 3)!.text).toMatch(/UPDATE/);
  });

  it('blanks comments without moving offsets', () => {
    const t = 'a -- x\nb /* y */ c';
    expect(blankComments(t)).toBe('a     \nb         c');
    expect(blankComments(t)).toHaveLength(t.length);
  });

  it('knows which statements a read-only database accepts', () => {
    expect(isReadOnlyStatement('-- note\n select * from x')).toBe(true);
    expect(isReadOnlyStatement("SELECT 'for update' FROM x")).toBe(true);
    expect(isReadOnlyStatement('select * from x for update')).toBe(false);
    expect(isReadOnlyStatement('update x set a = 1')).toBe(false);
    expect(isReadOnlyStatement('/* select */ delete from x')).toBe(false);
    expect(statementKind('/* c */\n  insert into x values (1)')).toBe('INSERT');
  });

  it('turns :name placeholders into ? marks, not inside strings, identifiers or comments', () => {
    expect(parameters(`SELECT * FROM t WHERE a = :a AND b = ':b' AND "c:d" = :a -- :e\n AND t = '10:30' AND x = :x_1`)).toEqual({
      sql: `SELECT * FROM t WHERE a = ? AND b = ':b' AND "c:d" = ? -- :e\n AND t = '10:30' AND x = ?`,
      names: ['a', 'a', 'x_1'],
    });
    expect(parameterNames('select :b, :a, :b')).toEqual(['b', 'a']);
  });

  it('types the parameter values', () => {
    expect(parameterValue('42')).toBe(42);
    expect(parameterValue('-1.5')).toBe(-1.5);
    expect(parameterValue('USA')).toBe('USA');
    expect(parameterValue('007a')).toBe('007a');
    expect(parameterValue('')).toBeNull();
    expect(parameterValue('?')).toBeNull();
    expect(parameterValue('99999999999999999999')).toBe('99999999999999999999');
  });

  it('reads the -- @db header', () => {
    expect(headerDatabase('-- @db s2k\nselect 1')).toEqual({ db: 's2k' });
    expect(headerDatabase('-- my query\n--   @DB  myproject/sports\nselect 1')).toEqual({ project: 'myproject', db: 'sports' });
    expect(headerDatabase('select 1\n-- @db s2k')).toBeUndefined();
  });

  it('cleans driver messages and adds hints for common errors', () => {
    expect(cleanSqlError('[DataDirect][OpenEdge JDBC Driver][OpenEdge] Table/view/synonym not found (7519)')).toBe('Table/view/synonym not found (7519)');
    expect(sqlErrorHint('Column Name in table PUB.Customer has value exceeding its max length or precision.')).toMatch(/dbtool/);
    expect(sqlErrorHint('Connection refused: connect')).toMatch(/SQL broker/);
    expect(sqlErrorHint('Syntax error')).toBeUndefined();
  });

  it('writes a SELECT for a table', () => {
    expect(selectStatement('Customer')).toBe('SELECT TOP 100\n  *\nFROM PUB."Customer"');
    expect(selectStatement('Order', ['Order-Num', 'Name'], 10)).toBe('SELECT TOP 10\n  "Order-Num",\n  "Name"\nFROM PUB."Order"');
  });
});

describe('SQL engine jar', () => {
  it('is built from the current sources (npm run build:java)', async () => {
    const { sourceHash } = (await import(path.resolve(__dirname, '../../java/build.mjs'))) as { sourceHash(): string };
    const recorded = fs.readFileSync(path.resolve(__dirname, '../../java/sql-helper.sha256'), 'utf8').trim();
    expect(recorded, 'java/src changed: run npm run build:java').toBe(sourceHash());
    expect(fs.existsSync(path.resolve(__dirname, '../../java/sql-helper.jar'))).toBe(true);
  });
});
