import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';

export const snapshotName = z.string().regex(/^raw[a-f0-9]{20}$/);
export const taskId = z
  .string()
  .regex(/^UPID:[a-zA-Z0-9@._:!-]+$/)
  .max(512);
const row = z.object({
  name: z.string(),
  description: z.string(),
  snaptime: z.number().int().positive().optional(),
  vmstate: z.literal(0).optional(),
  snapstate: z.never().optional(),
  parent: snapshotName.optional(),
});
type Request = (path: string, method?: 'GET' | 'POST', body?: URLSearchParams) => Promise<unknown>;
export async function checkpoints(
  call: Request,
  node: string,
  path: string,
  id: string,
  live: Record<string, unknown>,
  capacity: boolean,
) {
  const rows = z
    .array(row)
    .max(101)
    .parse(await call(path + 'snapshot'));
  const current = rows.filter((r) => r.name === 'current');
  if (current.length !== 1 || new Set(rows.map((r) => r.name)).size !== rows.length)
    throw Error('Ambiguous snapshot inventory');
  const description = 'RAW ' + id;
  const saved = rows
    .filter((r) => r.name !== 'current')
    .map((r) => {
      if (
        !snapshotName.safeParse(r.name).success ||
        r.description !== description ||
        !r.snaptime ||
        r.vmstate !== 0
      )
        throw Error('Review unmanaged snapshots first');
      return { name: r.name, time: r.snaptime, ...(r.parent ? { parent: r.parent } : {}) };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
  if (rows.some((r) => r.parent && !saved.some((s) => s.name === r.parent)))
    throw Error('Unknown snapshot parent');
  const supported = z
    .object({ hasFeature: z.union([z.boolean(), z.literal(0), z.literal(1)]) })
    .parse(await call(path + 'feature?feature=snapshot')).hasFeature;
  async function validate(name: string) {
    if (!saved.some((r) => r.name === name)) throw Error('Unknown managed snapshot');
    const old = z
      .record(z.string(), z.unknown())
      .parse(await call(path + 'snapshot/' + snapshotName.parse(name) + '/config'));
    // PVE adds a timestamp, ancestry and a description to the saved VM configuration.
    const hardware = (args: Record<string, unknown>) =>
      Object.fromEntries(
        Object.entries(args).filter(
          ([k]) =>
            ![
              'digest',
              'description',
              'parent',
              'snaptime',
              'vmgenid',
              'runningmachine',
              'runningcpu',
            ].includes(k),
        ),
      );
    if (
      old.vmstate !== undefined ||
      old.description !== description ||
      old.snaptime !== saved.find((r) => r.name === name)?.time ||
      !isDeepStrictEqual(hardware(old), hardware(live))
    )
      throw Error('Snapshot configuration or guest identity changed');
  }
  async function task(receipt: string) {
    const result = z
      .object({ upid: taskId, status: z.literal('stopped'), exitstatus: z.string() })
      .parse(
        await call(
          'nodes/' + node + '/tasks/' + encodeURIComponent(taskId.parse(receipt)) + '/status',
        ),
      );
    if (result.upid !== receipt) throw Error('Task identity changed');
    return result.exitstatus === 'OK';
  }
  async function submit(name: string, restore: boolean) {
    snapshotName.parse(name);
    if (!supported || !capacity) throw Error('Check storage support and free capacity');
    if (restore) await validate(name);
    else if (saved.length >= 100 || saved.some((r) => r.name === name))
      throw Error('Snapshot name or limit conflict');
    const body = new URLSearchParams();
    if (restore) body.set('start', '0');
    else {
      body.set('snapname', name);
      body.set('vmstate', '0');
      body.set('description', description);
    }
    return taskId.parse(
      await call(path + 'snapshot' + (restore ? '/' + name + '/rollback' : ''), 'POST', body),
    );
  }
  return {
    saved,
    parent: current[0].parent,
    available: !!supported && capacity,
    validate,
    task,
    submit,
  };
}
