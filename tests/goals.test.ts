import { test, expect, vi } from 'vitest';
import Fastify from 'fastify';
import { goalRoutes } from '../server/goals';
test('goal operations target the daemon and never retry an uncertain mutation', async () => {
  const app = Fastify(),
    request = vi.fn().mockResolvedValue({ goal: null });
  goalRoutes(app, () => ({ request }));
  const target = { host: 'host', threadId: 'thread' };
  const post = (path: string, body: object) =>
    app.inject({ method: 'POST', url: '/api/sessions/' + path, payload: { ...target, ...body } });
  try {
    await post('goal', {});
    expect(request).toHaveBeenLastCalledWith('readGoal', { threadId: 'thread' });
    for (const [action, params] of [
      ['pause', { status: 'paused' }],
      ['resume', { status: 'active' }],
      ['edit', { objective: 'Updated objective' }],
    ] as const) {
      await post('goal-action', { action, objective: 'Updated objective' });
      expect(request).toHaveBeenLastCalledWith('setGoal', { threadId: 'thread', ...params });
    }
    await post('goal-action', { action: 'clear' });
    expect(request).toHaveBeenLastCalledWith('clearGoal', { threadId: 'thread' });
    const count = request.mock.calls.length;
    expect(
      (await post('goal-action', { action: 'edit', objective: ' ' })).statusCode,
    ).toBeGreaterThanOrEqual(400);
    expect(request).toHaveBeenCalledTimes(count);
    request.mockRejectedValueOnce(new Error('Outcome unknown'));
    expect((await post('goal-action', { action: 'pause' })).statusCode).toBe(500);
    expect(request).toHaveBeenCalledTimes(count + 1);
  } finally {
    await app.close();
  }
});
