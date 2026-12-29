import { spawn, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import type { WebSocket } from 'ws';
import { sshArgs, quote, type Host } from './rpc.js';
export class Terminals {
  private active = new Map<
    string,
    { process: ChildProcess; clients: Set<WebSocket>; buffer: string; host: Host; name: string }
  >();
  attach(key: string, host: Host, root: string, ws: WebSocket) {
    let entry = this.active.get(key);
    if (!entry) {
      const name = 'cw-' + createHash('sha256').update(key).digest('hex').slice(0, 16);
      const process = spawn(
        'ssh',
        [
          ...sshArgs(host).slice(0, -1),
          '-tt',
          host.target,
          `env TERM=xterm-256color tmux new-session -A -s ${quote(name)} -c ${quote(root)}`,
        ],
        { stdio: 'pipe' },
      );
      entry = { process, clients: new Set(), buffer: '', host, name };
      this.active.set(key, entry);
      const e = entry;
      const emit = (b: Buffer) => {
        const text = b.toString();
        e.buffer = (e.buffer + text).slice(-200000);
        for (const c of e.clients)
          if (c.readyState === 1) c.send(JSON.stringify({ type: 'output', text }));
      };
      process.stdout!.on('data', emit);
      process.stderr!.on('data', emit);
      process.on('error', () => {});
      process.on('exit', () => {
        for (const c of e.clients) c.close(1011, 'Terminal detached; reconnect to tmux');
        if (this.active.get(key) === e) this.active.delete(key);
      });
      process.stdin!.on('error', () => {});
    }
    const e = entry;
    e.clients.add(ws);
    ws.send(JSON.stringify({ type: 'output', text: e.buffer }));
    ws.on('message', (b) => {
      if (this.active.get(key) !== e) return;
      try {
        const m = JSON.parse(b.toString());
        if (m.type === 'input' && typeof m.text === 'string' && m.text.length <= 65536)
          e.process.stdin!.write(m.text);
        else if (
          m.type === 'resize' &&
          Number.isInteger(m.cols) &&
          Number.isInteger(m.rows) &&
          m.cols >= 20 &&
          m.cols <= 500 &&
          m.rows >= 5 &&
          m.rows <= 200
        ) {
          const p = spawn(
            'ssh',
            [...sshArgs(host), `tmux resize-window -t ${quote(e.name)} -x ${m.cols} -y ${m.rows}`],
            { stdio: 'ignore' },
          );
          p.on('error', () => {});
        }
      } catch {
        ws.close(1008, 'Invalid terminal message');
      }
    });
    ws.on('close', () => {
      e.clients.delete(ws);
      if (!e.clients.size) {
        e.process.kill();
        if (this.active.get(key) === e) this.active.delete(key);
      }
    });
  }
  detach(id: string) {
    for (const [key, e] of this.active)
      if (e.host.id === id) {
        this.active.delete(key);
        for (const client of e.clients) client.close(1000, 'Host disconnected');
        e.process.kill();
      }
  }
  close() {
    for (const e of this.active.values()) e.process.kill();
    this.active.clear();
  }
}
