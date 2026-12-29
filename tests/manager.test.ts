import { test, expect, vi, afterEach } from 'vitest';
import { randomUUID } from 'node:crypto';
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  rmSync,
  symlinkSync,
  chmodSync,
  statSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { manager, type Driver } from '../infrastructure/manager/operations.js';
import { locked, readRegular } from '../infrastructure/manager/storage.js';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'standalone-'));
  dirs.push(dir);
  const base = join(dir, 'data'),
    queue = join(dir, 'queue');
  for (const sub of ['requests', 'status'])
    mkdirSync(join(queue, sub), { recursive: true, mode: 0o750 });
  const account = { queue, provider: 'proxmox' as const, instance: 'lab' };
  const job = { name: 'demo', size: 'small', id: randomUUID(), created: Date.now() };
  const request = join(queue, 'requests', job.id + '.json');
  const publication = join(queue, 'status', job.id + '.json');
  writeFileSync(request, JSON.stringify(job));
  const driver: Driver = {
    async define() {
      return {
        allocations: ['slot-1'],
        summary: ['Example'],
        credentials: {},
        files: {
          'main.tf':
            'resource "terraform_data" "example" { input = "fixture" }\noutput "id" { value = terraform_data.example.id }\n',
        },
        expected: [
          {
            type: 'terraform_data',
            address: 'terraform_data.example',
            provider: 'terraform.io/builtin/terraform',
            matches: (r) => r.input === 'fixture',
          },
        ],
      };
    },
    verifyOutput(_job, output) {
      const id = (output as { id: { value: string } }).id.value;
      if (!id) throw new Error('Missing ID');
      return { resourceId: id };
    },
  };
  const tf = {
    prepare: vi.fn(() => ['terraform_data.example']),
    inputs: vi.fn(() => ({ plan: Buffer.from('plan'), state: null as Buffer<ArrayBuffer> | null })),
    inspect: vi.fn(() => ['terraform_data.example']),
    apply: vi.fn(),
    output: vi.fn(() => ({ id: { value: 'created' } })),
    reconcile: vi.fn(),
  };
  const start = () => manager(base, account, driver, () => tf);
  return { start, base, account, driver, tf, job, request, publication, id: job.id };
}
test('inherited file lock excludes other manager commands and releases on failure', async () => {
  const { start } = fixture();
  const m = start();
  await locked(m.root, async () => {
    await expect(start().list()).rejects.toThrow(/busy/);
  });
  await expect(
    locked(m.root, async () => {
      throw new Error('fail');
    }),
  ).rejects.toThrow('fail');
  expect(await m.list()).toEqual([]);
});
test('changed state, approval, settings, provider availability, and duplicate requests fail closed', async () => {
  const { start, id, tf, job, account, publication, driver } = fixture();
  const m = start();
  const result = await m.execute('plan', id);
  if (!('digest' in result)) throw new Error();
  expect(readFileSync(publication, 'utf8')).toBe('{"phase":"review"}');
  expect(statSync(publication).mode & 0o777).toBe(0o640);
  await expect(start().execute('approve', id, 'wrong')).rejects.toThrow(/Approval/);
  tf.inputs.mockReturnValueOnce({ plan: Buffer.from('plan'), state: Buffer.from('other') });
  await expect(start().execute('approve', id, result.digest)).rejects.toThrow(/expired/);
  const id2 = randomUUID();
  writeFileSync(
    join(account.queue, 'requests', id2 + '.json'),
    JSON.stringify({ ...job, id: id2, name: 'another' }),
  );
  await expect(m.execute('plan', id2)).rejects.toThrow(/reserved/);
  await m.execute('decline', id2);
  const define = driver.define;
  driver.define = async (job) => ({ ...(await define(job)), credentials: { KEY: 'changed' } });
  await expect(m.execute('approve', id, result.digest)).rejects.toThrow(/expired/);
  driver.define = async () => {
    throw new Error('unavailable');
  };
  await expect(m.execute('approve', id, result.digest)).rejects.toThrow(/unavailable/);
  expect(tf.apply).not.toHaveBeenCalled();
});
test('uncertain apply survives restart and reconciliation never applies again', async () => {
  const { start, id, tf, publication } = fixture();
  const review = await start().execute('plan', id);
  if (!('digest' in review)) throw new Error();
  tf.apply.mockImplementationOnce(() => {
    throw new Error('interrupted');
  });
  await expect(start().execute('approve', id, review.digest)).rejects.toThrow(/Uncertain/);
  expect(JSON.parse(readFileSync(publication, 'utf8')).phase).toBe('check');
  for (const op of ['approve', 'plan', 'decline'] as const)
    await expect(start().execute(op, id, review.digest)).rejects.toThrow(/handled/);
  tf.reconcile.mockImplementationOnce(() => {
    throw new Error('drift');
  });
  await expect(start().execute('recover', id)).rejects.toThrow(/drift/);
  expect(await start().execute('recover', id)).toEqual({ phase: 'enroll', resourceId: 'created' });
  expect(tf.apply).toHaveBeenCalledTimes(1);
  expect((await start().list())[0].inventory?.resourceId).toBe('created');
});
test('rejects writable status directories, exposed secrets, untrusted paths and symlink requests', async () => {
  const { start, id, account, request } = fixture();
  chmodSync(join(account.queue, 'status'), 0o777);
  expect(start).toThrow(/Unsafe/);
  chmodSync(join(account.queue, 'status'), 0o750);
  chmodSync(request, 0o644);
  expect(() => readRegular(request, true)).toThrow(/Unsafe/);
  await expect(start().execute('plan', '../../wrong')).rejects.toThrow();
  rmSync(request);
  symlinkSync('/dev/null', request);
  await expect(start().execute('plan', id)).rejects.toThrow();
});
test.runIf(process.env.RAW_TEST_TERRAFORM === '1')(
  'real saved plan and isolated built-in terraform_data apply',
  async () => {
    const { base, account, driver, id } = fixture();
    const m = manager(base, account, driver);
    const review = await m.execute('plan', id);
    if (!('digest' in review)) throw new Error();
    expect(await m.execute('approve', id, review.digest)).toMatchObject({ phase: 'enroll' });
    expect((await m.list())[0].inventory?.resourceId).toBeTruthy();
    await expect(m.execute('approve', id, review.digest)).rejects.toThrow(/handled/);
  },
);

import { backup, restore } from '../infrastructure/manager/snapshot.js';
import { renameSync } from 'node:fs';
test('offline restore checks hashes, rejects active state and prevents replay of old approvals', async () => {
  const { start, account, id, base } = fixture();
  const service = start(),
    target = join(base, 'snapshot');
  const review = await service.execute('plan', id);
  if (!('digest' in review)) throw new Error();
  expect(await backup(service.root, account, target)).toEqual({ saved: 1 });
  await expect(restore(service.root, account, target)).rejects.toThrow(/empty/);
  renameSync(service.root, service.root + '.offline');
  const recovered = start();
  const file = join(target, id, 'journal.json'),
    bytes = readFileSync(file);
  writeFileSync(file, '{}');
  await expect(restore(recovered.root, account, target)).rejects.toThrow(/Damaged/);
  writeFileSync(file, bytes);
  renameSync(recovered.root, recovered.root + '.failed');
  expect(await restore(start().root, account, target)).toEqual({ restored: 1 });
  expect((await start().list())[0].phase).toBe('check');
  await expect(start().execute('approve', id, review.digest)).rejects.toThrow(/handled/);
});

test('only enrolled inventory can be registered and mobile pairing remains independent', async () => {
  const { start, id, publication } = fixture();
  const service = start();
  await expect(service.register(id, async () => 'ready')).rejects.toThrow(/provisioned/);
  const review = await service.execute('plan', id);
  if (!('digest' in review)) throw new Error();
  await service.execute('approve', id, review.digest);
  const status = () => JSON.parse(readFileSync(publication, 'utf8'));
  await service.register(
    id,
    async (_dir, _guest, progress) => {
      progress('login');
      return 'sign-in';
    },
    true,
  );
  expect(status()).toEqual({ step: 'login', phase: 'sign-in', mobile: 'pending' });
  await expect(start().confirmedMobile(id)).rejects.toThrow();
  await start().register(
    id,
    async (_dir, _guest, progress) => {
      progress('connection');
      progress('registered');
      return 'ready';
    },
    true,
  );
  expect(status()).toEqual({ phase: 'ready', step: 'registered', mobile: 'pending' });
  await start().confirmedMobile(id);
  expect(status().mobile).toBe('confirmed');
});

test('quote drift invalidates approval and offline reconciliation uses the reviewed quote', async () => {
  const { start, id, tf, driver } = fixture();
  const define = driver.define;
  let disk = 80;
  driver.define = async (job, mode) => ({
    ...(await define(job)),
    quote: mode === 'recover' ? undefined : JSON.stringify({ disk }),
  });
  const first = await start().execute('plan', id);
  if (!('digest' in first)) throw Error();
  disk = 60;
  await expect(start().execute('approve', id, first.digest)).rejects.toThrow(/specifications/);
  disk = 80;
  await expect(start().execute('approve', id, first.digest)).rejects.toThrow(/Approval/);
  expect(tf.apply).not.toHaveBeenCalled();
  const next = await start().execute('plan', id);
  if (!('digest' in next)) throw Error();
  tf.apply.mockImplementationOnce(() => {
    throw Error('partial creation');
  });
  await expect(start().execute('approve', id, next.digest)).rejects.toThrow(/Uncertain/);
  await expect(start().execute('recover', id)).resolves.toMatchObject({ phase: 'enroll' });
  expect(tf.apply).toHaveBeenCalledTimes(1);
});
