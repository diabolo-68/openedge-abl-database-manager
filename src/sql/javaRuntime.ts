/**
 * Which Java runs the SQL engine, and its class path. Pure (unit tested).
 *
 * Order, first match wins:
 *   1. the setting ablDbManager.sql.javaHome (your own Java; ${env:VAR} is expanded)
 *   2. the JAVA_HOME environment variable
 *   3. JAVA_HOME of $DLC/properties/java.properties (the Java that OpenEdge 12 was installed with)
 *   4. $DLC/jdk (OpenEdge 11 ships one)
 */
import { pathFor } from '../config/projectConfig';

export type JavaSource = 'setting' | 'JAVA_HOME' | 'java.properties' | 'DLC/jdk';

export interface JavaLookup {
  platform: NodeJS.Platform;
  setting?: string;
  env: Record<string, string | undefined>;
  dlc?: string;
  exists(file: string): boolean;
  readFile(file: string): string | undefined;
}

export interface JavaChoice {
  javaHome: string;
  /** java executable */
  java: string;
  source: JavaSource;
}

export const JAVA_SETTING = 'ablDbManager.sql.javaHome';

/** ${env:NAME} → value of the environment variable (empty when unset) */
export function expandEnv(value: string, env: Record<string, string | undefined>): string {
  return value.replace(/\$\{env:([^}]+)\}/g, (_, name: string) => env[name] ?? '');
}

/** JAVA_HOME=... of a java.properties file (Java properties syntax: `key=value`, `key: value`, # comments) */
export function javaPropertiesHome(text: string): string | undefined {
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#') || line.startsWith('!')) continue;
    const m = /^JAVA_HOME\s*[=:]\s*(.*)$/.exec(line);
    if (m && m[1].trim()) return m[1].trim().replace(/\\\\/g, '\\').replace(/\\:/g, ':');
  }
  return undefined;
}

export function javaExecutable(javaHome: string, platform: NodeJS.Platform): string {
  return pathFor(platform).join(javaHome, 'bin', platform === 'win32' ? 'java.exe' : 'java');
}

export function resolveJava(o: JavaLookup): JavaChoice {
  const P = pathFor(o.platform);
  const candidates: [JavaSource, string | undefined][] = [
    ['setting', o.setting?.trim() ? expandEnv(o.setting.trim(), o.env) : undefined],
    ['JAVA_HOME', o.env.JAVA_HOME?.trim() || undefined],
  ];
  if (o.dlc) {
    const props = o.readFile(P.join(o.dlc, 'properties', 'java.properties'));
    candidates.push(['java.properties', props ? javaPropertiesHome(props) : undefined]);
    candidates.push(['DLC/jdk', P.join(o.dlc, 'jdk')]);
  }
  for (const [source, home] of candidates) {
    if (!home) continue;
    const java = javaExecutable(home, o.platform);
    if (o.exists(java)) return { javaHome: home, java, source };
    // a Java chosen on purpose that does not exist is an error, not a reason to take another one
    if (source === 'setting') throw new Error(`${JAVA_SETTING} is ${home}, but ${java} does not exist. Set it to the folder of a Java 8 or later (the one with bin/java).`);
  }
  throw new Error(`No Java found for the SQL engine. Set ${JAVA_SETTING} (or JAVA_HOME) to the folder of a Java 8 or later.`);
}

/** Class path of the SQL engine: the helper jar and the OpenEdge JDBC driver of the runtime */
export function sqlClassPath(helperJar: string, dlc: string, platform: NodeJS.Platform): string {
  const P = pathFor(platform);
  return [helperJar, P.join(dlc, 'java', 'openedge.jar')].join(platform === 'win32' ? ';' : ':');
}
