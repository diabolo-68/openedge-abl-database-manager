import { ChildProcess, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { EventEmitter } from 'node:events';
import * as fs from 'node:fs';
import * as net from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';
import type { Logger } from '../util/logger';
import { writePrivateFile } from '../util/files';
import { backendTempDir, buildBackendArgs, progresExecutable } from './commandLine';
import {
  BackendError,
  ERR_BACKEND_GONE,
  ERR_TIMEOUT,
  IncomingMessage,
  MessageDecoder,
  RpcResponse,
  encodeMessage,
  isResponse,
} from './protocol';

export interface BackendDatabase {
  name: string;
  connect: string;
  aliases?: string[];
}

export interface BackendProcedure {
  name: string;
  mode: string;
}

export interface BackendStartOptions {
  dlc: string;
  /** Working directory of the session (the project root: relative -db paths resolve from here) */
  cwd: string;
  /** Folder holding ddServer.p and dd/*.p */
  ablDir: string;
  /** Folder for log, temp files and the parameter file */
  workDir: string;
  propath: string[];
  databases: BackendDatabase[];
  procedures?: BackendProcedure[];
  charset?: string;
  projectExtraParameters?: string;
  userExtraParameters?: string;
  /** Default STOP-AFTER for requests, seconds */
  timeoutSeconds: number;
  hooksProcedure?: string;
  startupTimeoutMs?: number;
  logger?: Logger;
}

export interface DatabaseStatus {
  name: string;
  connected: boolean;
  readOnly?: boolean;
  dbType?: string;
  physicalName?: string;
  version?: string;
  codepage?: string;
  error?: string;
}

export interface HelloInfo {
  proversion: string;
  propath: string;
  databases: DatabaseStatus[];
}

export type BackendState = 'stopped' | 'starting' | 'ready' | 'failed';

interface Pending {
  method: string;
  resolve: (v: unknown) => void;
  reject: (e: Error) => void;
  timer: NodeJS.Timeout;
}

export interface RequestOptions {
  /** STOP-AFTER in seconds for this request (defaults to the backend timeout) */
  timeoutSeconds?: number;
}

/**
 * One ABL backend session (_progres -b ddServer.p) connected back to us over a localhost socket.
 */
export class AblBackend extends EventEmitter {
  private proc?: ChildProcess;
  private server?: net.Server;
  private socket?: net.Socket;
  private readonly pending = new Map<number, Pending>();
  private nextId = 1;
  private output = '';
  private _state: BackendState = 'stopped';
  private _hello?: HelloInfo;
  private startPromise?: Promise<HelloInfo>;

  constructor(readonly options: BackendStartOptions) {
    super();
  }

  get state(): BackendState {
    return this._state;
  }

  get hello(): HelloInfo | undefined {
    return this._hello;
  }

  get pid(): number | undefined {
    return this.proc?.pid;
  }

  get logFile(): string {
    return path.join(this.options.workDir, 'backend.log');
  }

  private setState(s: BackendState): void {
    if (this._state !== s) {
      this._state = s;
      this.emit('state', s);
    }
  }

  start(): Promise<HelloInfo> {
    if (!this.startPromise) this.startPromise = this.doStart();
    return this.startPromise;
  }

  private doStart(): Promise<HelloInfo> {
    const o = this.options;
    const log = o.logger;
    this.setState('starting');
    this.output = '';
    const tempDir = backendTempDir(o.workDir, os.tmpdir());
    // the work folder holds the log and the parameter file even when the temp folder is elsewhere
    fs.mkdirSync(o.workDir, { recursive: true });
    fs.mkdirSync(tempDir, { recursive: true });
    const token = randomBytes(24).toString('hex');
    const paramFile = path.join(o.workDir, `start-${randomBytes(8).toString('hex')}.json`);

    return new Promise<HelloInfo>((resolve, reject) => {
      let settled = false;
      const fail = (err: Error) => {
        if (settled) return;
        settled = true;
        clearTimeout(startTimer);
        this.setState('failed');
        this.cleanup();
        reject(err);
      };

      const server = net.createServer((sock) => {
        if (this.socket) {
          sock.destroy(); // only one authenticated connection
          return;
        }
        // the slot is taken only after the token handshake: another local process that connects first (and sends
        // nothing, or a wrong token) cannot block the backend; each connection gets its own decoder until then
        sock.setNoDelay(true);
        let authenticated = false;
        const decoder = new MessageDecoder();
        sock.on('data', (chunk) => {
          let messages: unknown[];
          try {
            messages = decoder.push(chunk);
          } catch (e) {
            log?.error(`backend protocol error: ${(e as Error).message}`);
            sock.destroy();
            return;
          }
          for (const m of messages as IncomingMessage[]) {
            if (!authenticated) {
              const params = (m as { method?: string; params?: Record<string, unknown> }).params ?? {};
              if (!this.socket && (m as { method?: string }).method === 'hello' && params.token === token) {
                authenticated = true;
                this.socket = sock;
                // no further connection is needed
                server.close();
                settled = true;
                clearTimeout(startTimer);
                this._hello = {
                  proversion: String(params.proversion),
                  propath: String(params.propath),
                  databases: (params.databases as DatabaseStatus[]) ?? [],
                };
                this.setState('ready');
                resolve(this._hello);
              } else {
                log?.warn('backend connection rejected: bad handshake');
                sock.destroy();
                return;
              }
              continue;
            }
            this.onMessage(m);
          }
        });
        sock.on('close', () => {
          if (this.socket !== sock) return;
          this.socket = undefined;
          this.failPending('backend connection closed');
        });
        sock.on('error', (e) => log?.warn(`backend socket error: ${e.message}`));
      });
      this.server = server;
      server.on('error', fail);

      server.listen(0, '127.0.0.1', () => {
        const port = (server.address() as net.AddressInfo).port;
        writePrivateFile(
          paramFile,
          JSON.stringify({
            port,
            token,
            propath: o.propath,
            databases: o.databases,
            procedures: o.procedures ?? [],
            timeout: o.timeoutSeconds,
            hooks: o.hooksProcedure ?? '',
          }),
        );
        const exe = progresExecutable(o.dlc);
        const args = buildBackendArgs({
          dlc: o.dlc,
          serverProcedure: path.join(o.ablDir, 'ddBoot.p'),
          paramFile,
          logFile: this.logFile,
          tempDir,
          charset: o.charset,
          projectExtraParameters: o.projectExtraParameters,
          userExtraParameters: o.userExtraParameters,
        });
        log?.info(`starting backend: ${exe} ${args.join(' ')} (cwd ${o.cwd})`);
        let proc: ChildProcess;
        try {
          proc = spawn(exe, args, {
            cwd: o.cwd,
            env: { ...process.env, DLC: o.dlc, PROPATH: o.ablDir, TERM: process.env.TERM ?? 'xterm' },
            stdio: ['ignore', 'pipe', 'pipe'],
            windowsHide: true,
          });
        } catch (e) {
          fail(e as Error);
          return;
        }
        this.proc = proc;
        proc.stdout?.on('data', (d) => this.appendOutput(String(d)));
        proc.stderr?.on('data', (d) => this.appendOutput(String(d)));
        proc.on('error', (e) => fail(new Error(`cannot start ${exe}: ${e.message}`)));
        proc.on('exit', (code, signal) => {
          log?.info(`backend exited (code ${code}, signal ${signal})`);
          const current = this.proc === proc;
          if (current) this.proc = undefined;
          try {
            fs.rmSync(paramFile, { force: true });
          } catch {
            /* ignore */
          }
          this.emit('exit', code);
          if (!current) return; // an older (killed) session
          const detail = this.diagnostics();
          if (!settled) fail(new Error(`backend exited during startup (code ${code})${detail ? ':\n' + detail : ''}`));
          else {
            this.failPending('backend process exited');
            if (this._state !== 'stopped') this.setState('failed');
            this.cleanup();
          }
        });
      });

      const startTimer = setTimeout(
        () => fail(new Error(`backend did not connect within ${(o.startupTimeoutMs ?? 60000) / 1000}s\n${this.diagnostics()}`)),
        o.startupTimeoutMs ?? 60000,
      );
    });
  }

  private appendOutput(text: string): void {
    this.output = (this.output + text).slice(-8000);
    this.options.logger?.debug(`[backend] ${text.trimEnd()}`);
  }

  /** stdout/stderr and the end of the client log, for error reports */
  diagnostics(): string {
    let log = '';
    try {
      log = fs.readFileSync(this.logFile, 'utf8').split(/\r?\n/).slice(-15).join('\n');
    } catch {
      /* no log yet */
    }
    return [this.output.trim(), log.trim()].filter(Boolean).join('\n');
  }

  private onMessage(m: IncomingMessage): void {
    if (isResponse(m)) {
      const p = this.pending.get(m.id);
      if (!p) return;
      this.pending.delete(m.id);
      clearTimeout(p.timer);
      const r = m as RpcResponse;
      if (r.error) p.reject(new BackendError(r.error, p.method));
      else p.resolve(r.result);
    } else {
      this.emit('notification', m.method, m.params ?? {});
    }
  }

  async request<T = unknown>(method: string, params: Record<string, unknown> = {}, opts: RequestOptions = {}): Promise<T> {
    if (this._state !== 'ready') await this.start();
    const sock = this.socket;
    if (!sock || this._state !== 'ready') throw new BackendError({ code: ERR_BACKEND_GONE, message: 'backend is not running' }, method);
    const id = this.nextId++;
    const timeoutSeconds = opts.timeoutSeconds ?? this.options.timeoutSeconds;
    const sendParams = { ...params, timeout: timeoutSeconds };
    return new Promise<T>((resolve, reject) => {
      // Watchdog: the ABL side enforces STOP-AFTER; if it does not answer at all, kill it.
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new BackendError({ code: ERR_TIMEOUT, message: `${method}: no answer from backend after ${timeoutSeconds + 15}s` }, method));
        this.options.logger?.error(`backend unresponsive on ${method}, killing it`);
        this.kill();
      }, (timeoutSeconds + 15) * 1000);
      this.pending.set(id, { method, resolve: resolve as (v: unknown) => void, reject, timer });
      sock.write(encodeMessage({ id, method, params: sendParams }));
    });
  }

  private failPending(reason: string): void {
    for (const [id, p] of this.pending) {
      clearTimeout(p.timer);
      p.reject(new BackendError({ code: ERR_BACKEND_GONE, message: `${p.method}: ${reason}` }, p.method));
      this.pending.delete(id);
    }
  }

  /** Graceful stop: asks the session to quit, kills it if it does not. */
  async stop(): Promise<void> {
    if (this._state === 'stopped') return;
    const proc = this.proc;
    if (this.socket && this._state === 'ready') {
      try {
        const id = this.nextId++;
        this.socket.write(encodeMessage({ id, method: 'session.shutdown', params: {} }));
      } catch {
        /* ignore */
      }
    }
    this.setState('stopped');
    if (proc) {
      await new Promise<void>((resolve) => {
        const t = setTimeout(() => {
          proc.kill();
          resolve();
        }, 5000);
        proc.once('exit', () => {
          clearTimeout(t);
          resolve();
        });
      });
    }
    this.cleanup();
  }

  kill(): void {
    const proc = this.proc;
    this.proc = undefined;
    proc?.kill();
    this.setState('failed');
    this.cleanup();
  }

  private cleanup(): void {
    this.failPending('backend stopped');
    this.socket?.destroy();
    this.socket = undefined;
    this.server?.close();
    this.server = undefined;
    this.startPromise = undefined;
  }
}
