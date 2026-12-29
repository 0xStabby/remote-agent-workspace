import { site } from '../plugins/server.js';
import { EventEmitter } from 'node:events';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { Duplex } from 'node:stream';
import WebSocket, { type ClientOptions } from 'ws';

export type Host = {
  id: string;
  harness?: string;
  guestProfile?: 'personal' | 'dedicated';
  agentAccess?: 'workspace' | 'allow-full';
  name: string;
  target: string;
  vmid?: number;
  instance?: string;
  codex?: string;
  socket?: string;
  acp?: string;
  proxySudo?: boolean;
  identity?: string;
  knownHosts?: string;
  pinOnly?: boolean;
  roots: string[];
};
export type RpcMessage = {
  id?: number | string;
  method?: string;
  params?: Record<string, unknown>;
  result?: unknown;
  error?: { code: number; message: string };
};
// Codex's WebSocket transport rejects individual frames over 16 MiB.
const MAX_FRAME_BYTES = 8 * 1024 * 1024;
export const quote = (s: string) => "'" + s.replaceAll("'", "'\\''") + "'";
export function sshArgs(host: Host) {
  if (host.pinOnly && (!host.identity || !host.knownHosts))
    throw new Error('Missing managed SSH identity or pin');
  return [
    '-F',
    '/dev/null',
    '-o',
    'BatchMode=yes',
    '-o',
    'StrictHostKeyChecking=yes',
    '-o',
    'ConnectTimeout=8',
    '-o',
    'ServerAliveInterval=15',
    '-o',
    'ServerAliveCountMax=2',
    ...(host.pinOnly
      ? [
          '-o',
          'GlobalKnownHostsFile=/dev/null',
          '-o',
          'IdentityAgent=none',
          '-o',
          'UpdateHostKeys=no',
        ]
      : []),
    ...(host.identity ? ['-i', host.identity, '-o', 'IdentitiesOnly=yes'] : []),
    ...(host.knownHosts ? ['-o', `UserKnownHostsFile=${host.knownHosts}`] : []),
    host.target,
  ];
}
export class CodexConnection extends EventEmitter {
  private ws?: WebSocket;
  private child?: ChildProcessWithoutNullStreams;
  private seq = 0;
  private pending = new Map<
    number,
    { resolve: (x: any) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }
  >();
  private connecting?: Promise<void>;
  private stopped = false;
  private retry?: NodeJS.Timeout;
  private failures = 0;
  readonly requests = new Map<string, RpcMessage>();
  state: 'offline' | 'connecting' | 'online' = 'offline';
  epoch = 0;
  constructor(
    readonly host: Host,
    private readonly socketFactory?: (options: ClientOptions) => WebSocket,
  ) {
    super();
  }
  async connect() {
    if (this.state === 'online') return;
    if (this.connecting) return this.connecting;
    this.stopped = false;
    this.connecting = this.open().finally(() => {
      this.connecting = undefined;
    });
    return this.connecting;
  }
  private async open() {
    this.state = 'connecting';
    this.emit('state', this.state);
    // Image-rich history pages can exceed 32 MiB; keep a bounded allowance for full turn data.
    const options: ClientOptions = {
      handshakeTimeout: 12000,
      perMessageDeflate: false,
      maxPayload: 128 * 1024 * 1024,
    };
    let ws: WebSocket;
    if (this.socketFactory) ws = this.socketFactory(options);
    else {
      const child = spawn('ssh', [...sshArgs(this.host), proxyCommand(this.host)], {
        stdio: 'pipe',
      });
      this.child = child;
      // The proxy transports raw WebSocket bytes, not JSONL. No TCP listener is exposed.
      const stream = Duplex.from({ readable: child.stdout, writable: child.stdin });
      child.stderr.resume();
      child.on('error', () => stream.destroy(new Error('SSH unavailable')));
      child.on('exit', () => stream.destroy());
      ws = new WebSocket('ws://localhost', { createConnection: () => stream as any, ...options });
    }
    this.ws = ws;
    ws.on('error', () => {});
    ws.on('message', (raw) => {
      try {
        this.handle(JSON.parse(raw.toString()) as RpcMessage);
      } catch {
        this.emit('protocolError', 'Invalid daemon event');
      }
    });
    ws.on('close', () => this.disconnected(ws));
    try {
      await new Promise<void>((resolve, reject) => {
        ws.once('open', resolve);
        ws.once('error', () => reject(new Error('Daemon connection failed')));
        ws.once('close', () => reject(new Error('Daemon disconnected')));
      });
      const result = await this.request('initialize', {
        clientInfo: {
          name: site.clientName ?? 'codex_workspace',
          title: 'Remote Agent Workspace',
          version: '0.1.0',
        },
        capabilities: { experimentalApi: true },
      });
      ws.send(JSON.stringify({ method: 'initialized' }));
      this.state = 'online';
      this.epoch++;
      this.failures = 0;
      this.emit('state', this.state);
      this.emit('ready', result);
    } catch (e) {
      ws.terminate();
      this.child?.kill();
      this.disconnected(ws);
      throw e;
    }
  }
  private handle(m: RpcMessage) {
    if (typeof m.id === 'number' && !m.method && this.pending.has(m.id)) {
      const p = this.pending.get(m.id)!;
      this.pending.delete(m.id);
      clearTimeout(p.timer);
      if (m.error) p.reject(new Error(m.error.message));
      else p.resolve(m.result);
      return;
    }
    if (m.method && m.id !== undefined) {
      this.requests.set(String(m.id), m);
      this.emit('request', m);
    } else if (m.method) {
      if (m.method === 'serverRequest/resolved') this.requests.delete(String(m.params?.requestId));
      this.emit('event', m);
    }
  }
  private disconnected(ws: WebSocket) {
    if (this.ws !== ws) return;
    this.ws = undefined;
    this.child?.kill();
    this.child = undefined;
    this.state = 'offline';
    this.requests.clear();
    for (const p of this.pending.values()) {
      clearTimeout(p.timer);
      p.reject(new Error('Connection lost; operation outcome unknown. Refresh before retrying.'));
    }
    this.pending.clear();
    this.emit('state', this.state);
    if (!this.stopped && !this.retry)
      this.retry = setTimeout(
        () => {
          this.retry = undefined;
          void this.connect().catch(() => {});
        },
        Math.min(30000, 1000 * 2 ** this.failures++),
      );
  }
  async request(method: string, params: unknown = {}): Promise<any> {
    if (site.prepareThread && ['thread/start', 'thread/resume', 'thread/fork'].includes(method)) {
      params = await site.prepareThread(
        this.host.id,
        params,
        async (threadId) =>
          (await this.sendRequest('thread/read', { threadId, includeTurns: false })).thread,
      );
    }
    return this.sendRequest(method, params);
  }
  private sendRequest(method: string, params: unknown): Promise<any> {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN)
      return Promise.reject(new Error('Host offline'));
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error('Daemon timeout; operation outcome unknown. Refresh before retrying.'));
      }, 45000);
      this.pending.set(id, { resolve, reject, timer });
      const ws = this.ws!;
      const json = JSON.stringify({ id, method, params });
      const onSend = (err?: Error) => {
        if (!err) return;
        clearTimeout(timer);
        this.pending.delete(id);
        reject(new Error('Send failed; refresh before retrying.'));
      };
      if (Buffer.byteLength(json) <= MAX_FRAME_BYTES) {
        ws.send(json, onSend);
        return;
      }
      const bytes = Buffer.from(json);
      // Keep one text message. Buffer slices preserve UTF-8 across frame boundaries.
      for (let start = 0; start < bytes.length; start += MAX_FRAME_BYTES) {
        const end = start + MAX_FRAME_BYTES;
        ws.send(bytes.subarray(start, end), { binary: false, fin: end >= bytes.length }, onSend);
      }
    });
  }
  respond(id: string, result: unknown, epoch: number) {
    if (epoch !== this.epoch || this.state !== 'online')
      throw new Error('Stale approval; reconnect and refresh');
    const request = this.requests.get(id);
    if (!request) throw new Error('Request already resolved or unavailable');
    this.ws!.send(JSON.stringify({ id: request.id, result }));
    this.requests.delete(id);
    this.emit('resolved', id);
  }
  close() {
    this.stopped = true;
    if (this.retry) clearTimeout(this.retry);
    this.retry = undefined;
    this.ws?.terminate();
    this.child?.kill();
  }
}

export function proxyCommand(host: Host) {
  if (!host.codex || !host.socket) throw Error('Missing Codex transport');
  return `${host.proxySudo ? 'sudo -n -- ' : ''}${quote(host.codex)} app-server proxy --sock ${quote(host.socket)}`;
}
