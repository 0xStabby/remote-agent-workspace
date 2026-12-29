import { expect, it } from 'vitest';
import { withPreviewSlot, retryPreviewRead } from '../server/preview-queue.js';
it('bounds host reads, releases failures and lets other hosts proceed', async () => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  let active = 0,
    peak = 0,
    started = 0;
  const jobs = Array.from({ length: 12 }, (_, i) =>
    withPreviewSlot('art', async () => {
      active++;
      started++;
      peak = Math.max(peak, active);
      await gate;
      active--;
      if (i === 0) throw new Error('read failed');
      return i;
    }),
  );
  await Promise.resolve();
  expect(started).toBe(4);
  expect(peak).toBe(4);
  await expect(withPreviewSlot('other', async () => 42)).resolves.toBe(42);
  release();
  const result = await Promise.allSettled(jobs);
  expect(result.filter((x) => x.status === 'fulfilled')).toHaveLength(11);
  expect(started).toBe(12);
  expect(peak).toBe(4);
  await expect(withPreviewSlot('art', async () => 99)).resolves.toBe(99);
});

it('retries only transient read failures with a finite budget', async () => {
  let attempts = 0;
  await expect(
    retryPreviewRead(async () => {
      if (++attempts < 3) throw new Error('Remote operation unavailable');
      return 7;
    }),
  ).resolves.toBe(7);
  expect(attempts).toBe(3);
  attempts = 0;
  await expect(
    retryPreviewRead(async () => {
      attempts++;
      throw new Error('Permission denied');
    }),
  ).rejects.toThrow('Permission denied');
  expect(attempts).toBe(1);
  attempts = 0;
  await expect(
    retryPreviewRead(async () => {
      attempts++;
      throw new Error('Remote operation unavailable');
    }),
  ).rejects.toThrow('Remote operation unavailable');
  expect(attempts).toBe(3);
});
