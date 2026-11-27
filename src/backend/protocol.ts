/**
 * Wire protocol between the extension and the ABL backend:
 * every message is 10 ASCII digits (UTF-8 payload byte length) followed by the JSON payload.
 */
export const HEADER_SIZE = 10;
export const MAX_MESSAGE_SIZE = 9_999_999_999;

export interface RpcRequest {
  id: number;
  method: string;
  params?: Record<string, unknown>;
}

export interface AblMessage {
  num: number;
  msg: string;
}

export interface RpcErrorBody {
  code: number;
  message: string;
  abl?: AblMessage[];
}

export interface RpcResponse {
  id: number;
  result?: unknown;
  error?: RpcErrorBody;
}

export interface RpcNotification {
  method: string;
  params?: Record<string, unknown>;
}

export type IncomingMessage = RpcResponse | RpcNotification;

export function isResponse(msg: IncomingMessage): msg is RpcResponse {
  return typeof (msg as RpcResponse).id === 'number';
}

export function encodeMessage(msg: unknown): Buffer {
  const body = Buffer.from(JSON.stringify(msg), 'utf8');
  if (body.length > MAX_MESSAGE_SIZE) throw new Error('message too large');
  const header = Buffer.from(String(body.length).padStart(HEADER_SIZE, '0'), 'ascii');
  return Buffer.concat([header, body]);
}

/** Incrementally decodes framed messages from a byte stream. */
export class MessageDecoder {
  private buffer: Buffer = Buffer.alloc(0);

  /** Adds a chunk and returns every complete message now available. */
  push(chunk: Buffer): unknown[] {
    this.buffer = this.buffer.length ? Buffer.concat([this.buffer, chunk]) : chunk;
    const out: unknown[] = [];
    for (;;) {
      if (this.buffer.length < HEADER_SIZE) break;
      const headerText = this.buffer.subarray(0, HEADER_SIZE).toString('ascii');
      if (!/^\d{10}$/.test(headerText)) {
        this.buffer = Buffer.alloc(0);
        throw new Error(`invalid message header '${headerText}'`);
      }
      const len = Number(headerText);
      if (this.buffer.length < HEADER_SIZE + len) break;
      const body = this.buffer.subarray(HEADER_SIZE, HEADER_SIZE + len).toString('utf8');
      this.buffer = this.buffer.subarray(HEADER_SIZE + len);
      out.push(len === 0 ? {} : JSON.parse(body));
    }
    return out;
  }

  get pendingBytes(): number {
    return this.buffer.length;
  }
}

/** Error raised for an RPC error response; keeps the ABL error numbers. */
export class BackendError extends Error {
  readonly code: number;
  readonly abl: AblMessage[];
  constructor(body: RpcErrorBody, readonly method?: string) {
    super(body.message);
    this.name = 'BackendError';
    this.code = body.code;
    this.abl = body.abl ?? [];
  }
  get ablNumbers(): number[] {
    return this.abl.map((m) => m.num);
  }
}

export const ERR_TIMEOUT = -32001;
export const ERR_STOP = -32002;
export const ERR_UNKNOWN_METHOD = -32601;
export const ERR_BACKEND_GONE = -32099;
