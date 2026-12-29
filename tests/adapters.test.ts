import { afterEach, expect, test, vi } from 'vitest';
import { harnesses, registry } from '../server/adapters/index.js';
import { HistoryNotStarted, NoActiveTurn } from '../server/adapters/types.js';
import { CodexConnection } from '../server/rpc.js';
import { hostSchema } from '../server/config.js';

const host = {
  id: 'dev',
  name: 'Dev',
  target: 'dev@example.org',
  roots: ['/work'],
  codex: '/bin/codex',
  socket: '/run/server.sock',
};
afterEach(() => {
  vi.restoreAllMocks();
});

test('legacy and explicit hosts resolve only to registered adapters', () => {
  const adapter = harnesses.get();
  expect(adapter.id).toBe('codex');
  expect(harnesses.get(hostSchema.parse(host).harness)).toBe(adapter);
  expect(harnesses.get(hostSchema.parse({ ...host, harness: 'codex' }).harness)).toBe(adapter);
  expect(hostSchema.safeParse({ ...host, harness: 'unknown' }).success).toBe(false);
  expect(() => harnesses.get('constructor')).toThrow(/Unknown/);
  expect(() => registry([adapter, adapter])).toThrow(/Duplicate/);
  const create = vi.fn(adapter.create);
  registry([{ ...adapter, id: 'fixture', create }])
    .get('fixture')
    .create(host)
    .close();
  expect(create).toHaveBeenCalledWith(host);
  expect(harnesses.has('fixture')).toBe(false);
});

test('only supported operations reach the transport and errors stay unambiguous', async () => {
  const send = vi.spyOn(CodexConnection.prototype, 'request').mockResolvedValue({});
  const c = harnesses.get().create(host);
  await expect(c.request('thread/start' as never, {})).rejects.toThrow(/Unsupported/);
  expect(send).not.toHaveBeenCalled();
  await c.request('listModels', {});
  expect(send).toHaveBeenCalledWith('model/list', {});
  const lost = new Error('Connection lost');
  send.mockRejectedValueOnce(lost);
  await expect(c.request('steer', {})).rejects.toBe(lost);
  expect(send).toHaveBeenCalledTimes(2);
  send.mockRejectedValueOnce(Error('no active turn to steer'));
  await expect(c.request('steer', {})).rejects.toBeInstanceOf(NoActiveTurn);
  send.mockRejectedValueOnce(Error('no rollout found for thread id t'));
  await expect(c.request('resumeSession', { threadId: 't' })).rejects.toBeInstanceOf(
    HistoryNotStarted,
  );
  c.close();
});

test('events, pending questions and epoch checks stay scoped to one host', async () => {
  const connect = vi.spyOn(CodexConnection.prototype, 'connect').mockResolvedValue();
  const c = harnesses.get().create(host),
    other = harnesses.get().create({ ...host, id: 'other' });
  const event = vi.fn();
  c.on('event', event);
  await c.connect();
  const transport = connect.mock.contexts[0] as unknown as CodexConnection;
  transport.emit('event', { method: 'turn/started' });
  expect(event).toHaveBeenCalledWith({ method: 'turn/started' });
  transport.requests.set('1', { id: 1, method: 'item/tool/requestUserInput' });
  expect(other.requests.size).toBe(0);
  expect(() => c.respond({ id: '1', epoch: 99, answers: {} })).toThrow(/Stale/);
  const respond = vi.spyOn(transport, 'respond').mockImplementation(() => {});
  c.respond({ id: '1', epoch: 3, answers: { choice: ['yes'] } });
  expect(respond).toHaveBeenCalledWith('1', { answers: { choice: { answers: ['yes'] } } }, 3);
  transport.requests.set('2', { id: 2, method: 'item/permissions/requestApproval' });
  expect(() => c.respond({ id: '2', epoch: 3, decision: 'accept' })).toThrow();
  expect(respond).toHaveBeenCalledTimes(1);
  c.close();
  other.close();
});
