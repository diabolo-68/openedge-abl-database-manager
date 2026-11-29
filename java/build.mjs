/**
 * Builds the SQL engine (java/sql-helper.jar) from java/src, for Java 8 and later (OpenEdge 11.7 ships Java 8).
 * Needs a JDK: --java-home <dir>, else JAVA_HOME, else javac / jar on the PATH.
 *   node java/build.mjs            build
 *   node java/build.mjs --check    only check that the jar matches the sources (CI)
 * The jar is committed, so building the extension never needs a JDK; java/sql-helper.sha256 records the sources it
 * was built from (a unit test fails when they changed without a rebuild).
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const srcDir = path.join(here, 'src');
const jarFile = path.join(here, 'sql-helper.jar');
const hashFile = path.join(here, 'sql-helper.sha256');

export function sources(dir = srcDir) {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...sources(p));
    else if (e.name.endsWith('.java')) out.push(p);
  }
  return out.sort();
}

/** Hash of the sources (names and contents, line endings normalised) */
export function sourceHash(dir = srcDir) {
  const h = createHash('sha256');
  for (const f of sources(dir)) {
    h.update(path.relative(dir, f).replace(/\\/g, '/'));
    h.update('\0');
    h.update(fs.readFileSync(f, 'utf8').replace(/\r\n/g, '\n'));
    h.update('\0');
  }
  return h.digest('hex');
}

function tool(name) {
  const args = process.argv;
  const i = args.indexOf('--java-home');
  const home = i > 0 ? args[i + 1] : process.env.JAVA_HOME;
  const exe = process.platform === 'win32' ? `${name}.exe` : name;
  if (home) {
    const p = path.join(home, 'bin', exe);
    if (!fs.existsSync(p)) throw new Error(`${p} not found: --java-home / JAVA_HOME must be a JDK`);
    return p;
  }
  return exe;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const hash = sourceHash();
  if (process.argv.includes('--check')) {
    const recorded = fs.existsSync(hashFile) ? fs.readFileSync(hashFile, 'utf8').trim() : '';
    if (recorded !== hash || !fs.existsSync(jarFile)) {
      console.error('java/sql-helper.jar is out of date: run npm run build:java');
      process.exit(1);
    }
    console.log('java/sql-helper.jar matches its sources');
    process.exit(0);
  }
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sql-helper-'));
  try {
    const classes = path.join(tmp, 'classes');
    fs.mkdirSync(classes);
    execFileSync(tool('javac'), ['--release', '8', '-Xlint:-options', '-encoding', 'UTF-8', '-d', classes, ...sources()], { stdio: 'inherit' });
    const manifest = path.join(tmp, 'MANIFEST.MF');
    fs.writeFileSync(manifest, `Main-Class: dd.sql.SqlHelper\nSource-Hash: ${hash}\n`);
    fs.rmSync(jarFile, { force: true });
    execFileSync(tool('jar'), ['cfm', jarFile, manifest, '-C', classes, '.'], { stdio: 'inherit' });
    fs.writeFileSync(hashFile, `${hash}\n`);
    console.log(`built ${path.relative(process.cwd(), jarFile)} (${fs.statSync(jarFile).size} bytes)`);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}
