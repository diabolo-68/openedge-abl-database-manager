/**
 * Reads the OpenEdge ABL extension (Riverside) project configuration: openedge-project.json,
 * its profiles and the active profile from .vscode/profile.json — with the same resolution
 * rules as the ABL extension, so ABL Database Manager never needs its own connection settings.
 *
 * Pure Node module (no vscode import) so it can be unit tested.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as jsonc from 'jsonc-parser';

export const PROJECT_FILE = 'openedge-project.json';
export const DEFAULT_PROFILE = 'default';

export interface DbConnection {
  /** Logical database name (or physical name when -ld is not used) */
  name: string;
  /** ABL connection string */
  connect: string;
  schemaFile?: string;
  aliases: string[];
  /** true when the connection string contains -RO */
  readOnly: boolean;
}

export interface StartupProcedure {
  name: string;
  mode: 'init' | 'once' | 'persistent' | 'super';
}

export interface BuildPathEntry {
  type: string;
  path: string;
}

export interface ResolvedProfile {
  name: string;
  oeversion?: string;
  graphicalMode?: boolean;
  extraParameters: string;
  /** Raw buildPath paths, ${DLC} not yet replaced */
  buildPath: string[];
  dbConnections: DbConnection[];
  procedures: StartupProcedure[];
}

export interface OpenEdgeProject {
  name: string;
  rootDir: string;
  configFile: string;
  charset?: string;
  activeProfile: string;
  profiles: Map<string, ResolvedProfile>;
}

export class ConfigError extends Error {
  constructor(
    message: string,
    readonly file: string,
    readonly offset?: number,
  ) {
    super(message);
    this.name = 'ConfigError';
  }
}

interface RawProfileValue {
  oeversion?: string;
  graphicalMode?: boolean;
  extraParameters?: string;
  buildPath?: { type?: string; path?: string }[];
  dbConnections?: unknown;
  procedures?: { name?: string; mode?: string }[];
}

interface RawConfig extends RawProfileValue {
  name?: string;
  artifactId?: string;
  charset?: string;
  profiles?: { name?: string; inherits?: string; value?: RawProfileValue }[];
}

export function isReadOnlyConnect(connect: string): boolean {
  return /(^|\s)-RO(\s|$)/i.test(connect);
}

/** Logical name implied by a connect string: -ld value, otherwise the basename of -db. */
export function logicalNameFromConnect(connect: string): string | undefined {
  const ld = /(?:^|\s)-ld\s+("[^"]+"|'[^']+'|\S+)/i.exec(connect);
  if (ld) return ld[1].replace(/^["']|["']$/g, '');
  const db = /(?:^|\s)-db\s+("[^"]+"|'[^']+'|\S+)/i.exec(connect);
  if (!db) return undefined;
  const p = db[1].replace(/^["']|["']$/g, '');
  return path.basename(p.replace(/\\/g, '/')).replace(/\.db$/i, '');
}

/**
 * dbConnections may be an array of objects (documented) or a plain connect string
 * (seen in profile examples): a string is split on each -db.
 */
export function normalizeDbConnections(raw: unknown): DbConnection[] | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw === 'string') {
    const parts = raw.split(/(?=(?:^|\s)-db\s)/i).map((p) => p.trim()).filter(Boolean);
    return parts.map((connect) => ({
      name: logicalNameFromConnect(connect) ?? connect,
      connect,
      aliases: [],
      readOnly: isReadOnlyConnect(connect),
    }));
  }
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((c): c is Record<string, unknown> => !!c && typeof c === 'object')
    .filter((c) => typeof c.connect === 'string')
    .map((c) => {
      const connect = String(c.connect);
      return {
        name: typeof c.name === 'string' && c.name ? c.name : (logicalNameFromConnect(connect) ?? connect),
        connect,
        schemaFile: typeof c.schemaFile === 'string' ? c.schemaFile : undefined,
        aliases: Array.isArray(c.aliases) ? c.aliases.filter((a): a is string => typeof a === 'string') : [],
        readOnly: isReadOnlyConnect(connect),
      };
    });
}

function normalizeProcedures(raw: RawProfileValue['procedures']): StartupProcedure[] | undefined {
  if (!raw) return undefined;
  return raw
    .filter((p) => typeof p?.name === 'string')
    .map((p) => ({
      name: p.name as string,
      mode: (['init', 'once', 'persistent', 'super'].includes(String(p.mode)) ? p.mode : 'once') as StartupProcedure['mode'],
    }));
}

interface PartialProfile {
  oeversion?: string;
  graphicalMode?: boolean;
  extraParameters?: string;
  buildPath?: string[];
  dbConnections?: DbConnection[];
  procedures?: StartupProcedure[];
}

function partialFrom(v: RawProfileValue | undefined): PartialProfile {
  if (!v) return {};
  return {
    oeversion: v.oeversion,
    graphicalMode: v.graphicalMode,
    extraParameters: v.extraParameters,
    buildPath: v.buildPath?.filter((b) => typeof b?.path === 'string').map((b) => b.path as string),
    dbConnections: normalizeDbConnections(v.dbConnections),
    procedures: normalizeProcedures(v.procedures),
  };
}

/** Same semantics as the ABL extension's ProfileConfig.overwriteValues(): only empty values are inherited. */
function inherit(child: PartialProfile, parent: PartialProfile): PartialProfile {
  return {
    oeversion: child.oeversion || parent.oeversion,
    graphicalMode: child.graphicalMode || parent.graphicalMode,
    extraParameters: child.extraParameters || parent.extraParameters,
    buildPath: child.buildPath ?? parent.buildPath,
    dbConnections: child.dbConnections ?? parent.dbConnections,
    procedures: child.procedures ?? parent.procedures,
  };
}

function finish(name: string, p: PartialProfile): ResolvedProfile {
  return {
    name,
    oeversion: p.oeversion,
    graphicalMode: p.graphicalMode,
    extraParameters: p.extraParameters ?? '',
    buildPath: p.buildPath ?? ['.'],
    dbConnections: p.dbConnections ?? [],
    procedures: p.procedures ?? [],
  };
}

export function parseProjectText(text: string, configFile: string): RawConfig {
  const errors: jsonc.ParseError[] = [];
  const raw = jsonc.parse(text, errors, { allowTrailingComma: true });
  if (errors.length) {
    const e = errors[0];
    throw new ConfigError(`${path.basename(configFile)}: ${jsonc.printParseErrorCode(e.error)} at offset ${e.offset}`, configFile, e.offset);
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new ConfigError(`${path.basename(configFile)}: not a JSON object`, configFile);
  return raw as RawConfig;
}

/** Reads `.vscode/profile.json` ({ "profile": "name" }); unknown names fall back to default. */
export function readActiveProfileName(rootDir: string, known: Iterable<string>): string {
  const f = path.join(rootDir, '.vscode', 'profile.json');
  try {
    const txt = JSON.parse(fs.readFileSync(f, 'utf8'));
    const name = txt?.profile;
    if (typeof name === 'string' && [...known].includes(name)) return name;
  } catch {
    /* missing or invalid: default profile */
  }
  return DEFAULT_PROFILE;
}

export function buildProject(raw: RawConfig, configFile: string, activeProfileOverride?: string): OpenEdgeProject {
  const rootDir = path.dirname(configFile);
  const defaults = partialFrom(raw);
  const partials = new Map<string, PartialProfile>([[DEFAULT_PROFILE, defaults]]);
  for (const p of raw.profiles ?? []) {
    if (!p?.name) continue;
    let value = partialFrom(p.value);
    if (p.inherits && partials.has(p.inherits)) value = inherit(value, partials.get(p.inherits)!);
    partials.set(p.name, value);
  }
  const profiles = new Map<string, ResolvedProfile>();
  for (const [name, p] of partials) profiles.set(name, finish(name, p));
  const active =
    activeProfileOverride && profiles.has(activeProfileOverride) ? activeProfileOverride : readActiveProfileName(rootDir, profiles.keys());
  return {
    name: raw.artifactId ?? raw.name ?? path.basename(rootDir),
    rootDir,
    configFile,
    charset: raw.charset,
    activeProfile: active,
    profiles,
  };
}

export function loadProject(configFile: string, activeProfileOverride?: string): OpenEdgeProject {
  let text: string;
  try {
    text = fs.readFileSync(configFile, 'utf8');
  } catch (e) {
    throw new ConfigError(`cannot read ${configFile}: ${(e as Error).message}`, configFile);
  }
  return buildProject(parseProjectText(text, configFile), configFile, activeProfileOverride);
}

export function activeProfile(project: OpenEdgeProject): ResolvedProfile {
  return project.profiles.get(project.activeProfile) ?? project.profiles.get(DEFAULT_PROFILE)!;
}

/** Path API of a platform: Windows paths on win32, POSIX paths elsewhere (Linux, dev containers, macOS) */
export function pathFor(platform: NodeJS.Platform): path.PlatformPath {
  return platform === 'win32' ? path.win32 : path.posix;
}

/**
 * A path from a configuration file, for the platform where the extension runs: on Linux / Unix a path written on
 * Windows (src\\abl) means src/abl — a backslash in a file name is legal there, but never meant in a project file.
 */
export function platformPath(p: string, platform: NodeJS.Platform = process.platform): string {
  return platform === 'win32' ? p : p.replace(/\\/g, '/');
}

/** Resolves a configured path from a base folder (absolute paths are kept) */
export function resolveConfigPath(base: string, p: string, platform: NodeJS.Platform = process.platform): string {
  const P = pathFor(platform);
  const n = platformPath(p, platform);
  return P.isAbsolute(n) ? P.normalize(n) : P.resolve(base, n);
}

/** Splits a propath (comma separated; also ; on Windows and : on Linux / Unix, like PROPATH in the environment) */
export function splitPropath(text: string, platform: NodeJS.Platform = process.platform): string[] {
  return text
    .split(platform === 'win32' ? /[,;]/ : /[,:]/)
    .map((p) => p.trim())
    .filter(Boolean);
}

/** Absolute propath for a profile: ${DLC} replaced, relative entries resolved from the project root. */
export function resolvePropath(project: OpenEdgeProject, profile: ResolvedProfile, dlc: string, platform: NodeJS.Platform = process.platform): string[] {
  return profile.buildPath.map((p) => resolveConfigPath(project.rootDir, p.replace(/\$\{DLC\}/g, dlc), platform));
}

export interface RuntimeEntry {
  name: string;
  path: string;
  default?: boolean;
}

/**
 * Resolves the DLC folder like the ABL extension: the runtime named `oeversion`, otherwise the
 * default runtime (abl.configuration.defaultRuntime, or the entry flagged default), otherwise $DLC.
 */
export function resolveDlc(
  oeversion: string | undefined,
  runtimes: RuntimeEntry[] | undefined,
  defaultRuntime: string | undefined,
  envDlc: string | undefined = process.env.DLC,
): string | undefined {
  const list = (runtimes ?? []).filter((r) => r && typeof r.name === 'string' && typeof r.path === 'string');
  const exact = list.find((r) => r.name === oeversion);
  if (exact) return exact.path;
  const dflt = defaultRuntime ? list.find((r) => r.name === defaultRuntime) : list.find((r) => r.default === true);
  if (dflt) return dflt.path;
  return envDlc || undefined;
}

/** true when `p` is `folder` or inside it (case-insensitive on Windows only) */
export function isInside(p: string, folder: string, platform: NodeJS.Platform = process.platform): boolean {
  const P = platform === 'win32' ? path.win32 : path.posix;
  const norm = (x: string) => (platform === 'win32' ? P.resolve(x).toLowerCase() : P.resolve(x));
  const a = norm(p);
  const f = norm(folder);
  return a === f || a.startsWith(f.endsWith(P.sep) ? f : f + P.sep);
}
