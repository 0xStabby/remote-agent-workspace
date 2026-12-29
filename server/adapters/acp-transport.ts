import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { quote, sshArgs, type Host } from '../rpc.js';

type Pending = {
  resolve: (value: any) => void;
  reject: (error: Error) => void;
  timer?: NodeJS.Timeout;
};
type Packet = {
  id?: string | number;
  method?: string;
  params?: any;
  result?: any;
  error?: unknown;
};
const max = 16 * 1024 * 1024;
export function launch(host: Host) {
  if (!host.acp?.startsWith('/') || host.proxySudo || !host.knownHosts)
    throw Error('A pinned ACP executable and SSH host are required');
  return spawn(
    'ssh',
    [...sshArgs(host), 'exec ' + quote(host.acp) + (host.harness === 'hermes' ? ' acp' : '')],
    { stdio: 'pipe' },
  );
}

// Each SSH process owns its pending calls. A replacement never inherits a request.
export class AcpTransport {
  private serial = 0;
  private pending = new Map<number, Pending>();
  private closed = false;
  constructor(
    private child: ChildProcessWithoutNullStreams,
    private receive: (packet: Packet) => void,
    private lost: () => void,
  ) {
    let buffer = '';
    child.stderr.resume();
    child.on('error', () => this.close());
    child.on('close', () => this.close());
    child.stdin.on('error', () => this.close());
    child.stdout.on('error', () => this.close());
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      if (this.closed) return;
      try {
        buffer += chunk;
        let end;
        while ((end = buffer.indexOf('\n')) >= 0) {
          const line = buffer.slice(0, end);
          buffer = buffer.slice(end + 1);
          if (Buffer.byteLength(line) > max) throw Error();
          if (!line.trim()) continue;
          const msg: Packet = JSON.parse(line);
          if (!msg || typeof msg !== 'object' || (msg as any).jsonrpc !== '2.0') throw Error();
          if (msg.method) this.receive(msg);
          else if (typeof msg.id === 'number') {
            const p = this.pending.get(msg.id);
            if (!p) continue;
            this.pending.delete(msg.id);
            clearTimeout(p.timer);
            if (msg.error)
              p.reject(
                Error('Agent rejected the ACP request. Check agent sign-in and permissions.'),
              );
            else p.resolve(msg.result);
          }
        }
        if (Buffer.byteLength(buffer) > max) throw Error();
      } catch {
        this.close();
      }
    });
  }
  private write(packet: Packet) {
    const line = JSON.stringify({ jsonrpc: '2.0', ...packet }) + '\n';
    if (
      this.closed ||
      !this.child.stdin.writable ||
      Buffer.byteLength(line) > max ||
      this.child.stdin.writableLength > max
    )
      throw Error('Agent connection unavailable or message too large');
    this.child.stdin.write(line);
  }
  call(method: string, params: unknown) {
    const id = ++this.serial;
    return new Promise<any>((resolve, reject) => {
      if (this.pending.size >= 128) return reject(Error('Too many outstanding agent requests'));
      try {
        this.write({ id, method, params });
        this.pending.set(id, {
          resolve,
          reject,
          timer:
            method === 'session/prompt' ? undefined : setTimeout(() => this.close(), 45000).unref(),
        });
      } catch (e) {
        reject(e);
      }
    });
  }
  notify(method: string, params: unknown) {
    this.write({ method, params });
  }
  reply(id: number | string, result?: unknown) {
    this.write(
      result === undefined
        ? { id, error: { code: -32601, message: 'Unsupported client operation' } }
        : { id, result },
    );
  }
  close() {
    if (this.closed) return;
    this.closed = true;
    for (const p of this.pending.values()) {
      clearTimeout(p.timer);
      p.reject(Error('Agent disconnected. Check session history before retrying.'));
    }
    this.pending.clear();
    this.child.kill();
    this.lost();
  }
}
