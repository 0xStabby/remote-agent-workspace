import { afterEach, describe, it, expect } from 'vitest';
import { WebSocketServer, WebSocket } from 'ws';
import { CodexConnection, quote, proxyCommand, type Host } from '../server/rpc.js';
const host: Host = {
  id: 'test',
  name: 'test',
  target: 'ubuntu@localhost',
  codex: '/bin/codex',
  socket: '/tmp/socket',
  roots: ['/tmp'],
};
let cleanup: (() => void)[] = [];
afterEach(() => {
  for (const c of cleanup) c();
  cleanup = [];
});
async function fixture(testHost = host) {
  const server = new WebSocketServer({ port: 0, host: '127.0.0.1' });
  await new Promise((r) => server.once('listening', r));
  const messages: any[] = [];
  let peer: WebSocket;
  server.on('connection', (s) => {
    peer = s;
    s.on('message', (b) => {
      const m = JSON.parse(b.toString());
      messages.push(m);
      if (m.method === 'initialize')
        s.send(JSON.stringify({ id: m.id, result: { userAgent: 'test' } }));
      else if (m.method === 'thread/list')
        s.send(JSON.stringify({ id: m.id, result: { data: [] } }));
    });
  });
  const connection = new CodexConnection(
    testHost,
    (options) => new WebSocket(`ws://127.0.0.1:${(server.address() as any).port}`, options),
  );
  cleanup.push(() => {
    connection.close();
    for (const c of server.clients) c.terminate();
    server.close();
  });
  await connection.connect();
  return { connection, messages, peer: () => peer! };
}
describe('shared daemon adapter', () => {
  it('initializes once and sends the requested operation without permission overrides', async () => {
    const f = await fixture();
    await f.connection.request('thread/list', { limit: 10 });
    expect(f.messages.filter((x) => x.method === 'initialize')).toHaveLength(1);
    expect(f.messages.at(-1)).toMatchObject({ method: 'thread/list', params: { limit: 10 } });
  });
  it('forgets approvals resolved by another client', async () => {
    const f = await fixture();
    f.peer().send(
      JSON.stringify({
        id: 44,
        method: 'item/commandExecution/requestApproval',
        params: { threadId: 't' },
      }),
    );
    await new Promise((r) => f.connection.once('request', r));
    expect(f.connection.requests.size).toBe(1);
    f.peer().send(
      JSON.stringify({
        method: 'serverRequest/resolved',
        params: { requestId: 44, threadId: 't' },
      }),
    );
    await new Promise((r) => f.connection.once('event', r));
    expect(() => f.connection.respond('44', { decision: 'accept' }, f.connection.epoch)).toThrow(
      'already resolved',
    );
  });
  it('rejects old-connection approval responses', async () => {
    const f = await fixture();
    expect(() => f.connection.respond('44', {}, f.connection.epoch - 1)).toThrow('Stale');
  });
  it('reports uncertain writes on disconnect without replay', async () => {
    const f = await fixture();
    const result = f.connection.request('turn/start', { threadId: 't', input: [] }).catch((e) => e);
    await new Promise((r) => setTimeout(r, 25));
    f.peer().terminate();
    expect((await result).message).toContain('outcome unknown');
    expect(f.messages.filter((x) => x.method === 'turn/start')).toHaveLength(1);
  });
  it('quotes SSH command arguments literally', () => {
    expect(quote("a'$(whoami)")).toBe("'a'\\''$(whoami)'");
  });
});

it('elevates only explicitly configured daemon proxy commands and quotes paths', () => {
  expect(proxyCommand(host)).toBe("'/bin/codex' app-server proxy --sock '/tmp/socket'");
  expect(
    proxyCommand({ ...host, proxySudo: true, codex: '/root/a b/codex', socket: '/tmp/$(id)' }),
  ).toBe("sudo -n -- '/root/a b/codex' app-server proxy --sock '/tmp/$(id)'");
});

it('keeps the shared connection usable after image-rich history exceeds 32 MiB', async () => {
  const f = await fixture();
  f.peer().on('message', (raw) => {
    const m = JSON.parse(raw.toString());
    if (m.method === 'thread/turns/list')
      f.peer().send(
        JSON.stringify({
          id: m.id,
          result: {
            data: [
              {
                id: 'large-turn',
                items: [{ type: 'imageGeneration', result: 'A'.repeat(36 * 1024 * 1024) }],
              },
            ],
            nextCursor: null,
          },
        }),
      );
  });
  const history = await f.connection.request('thread/turns/list', {
    threadId: 'images',
    limit: 15,
  });
  expect(history.data[0].items[0].result.length).toBe(36 * 1024 * 1024);
  expect(f.connection.state).toBe('online');
  expect(await f.connection.request('thread/list')).toEqual({ data: [] });
});
