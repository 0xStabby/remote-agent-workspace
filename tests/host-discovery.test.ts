import { test, expect } from 'vitest';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { discoveredHosts } from '../server/host-discovery';
const host = (id: string, vmid: number) => ({
  id,
  name: id,
  vmid,
  target: 'ubuntu@100.64.9.' + vmid,
  codex: '/home/dev/.local/bin/codex',
  socket: '/home/dev/.codex/app-server-control/app-server-control.sock',
  roots: ['/home/dev'],
});
test('discovers new inventory hosts without duplicating existing IDs, targets or VMs', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'hosts-')),
    file = join(dir, 'hosts.json');
  try {
    const manager = host('manager', 201),
      pixel = host('graphics', 207),
      sample = host('app-dev', 208);
    await writeFile(
      file,
      JSON.stringify([{ ...manager, id: 'compute-admin' }, pixel, pixel, sample]),
    );
    expect(await discoveredHosts(file, [manager])).toEqual([pixel, sample]);
    expect(await discoveredHosts(file, [manager, pixel, sample])).toEqual([]);
    await writeFile(file, '{');
    expect(await discoveredHosts(file, [manager])).toEqual([]);
    await writeFile(file, JSON.stringify([{ ...pixel, target: '-oProxyCommand=bad' }]));
    expect(await discoveredHosts(file, [manager])).toEqual([]);
    expect(await discoveredHosts(undefined, [])).toEqual([]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('VM numbers are local to each cluster while host IDs remain global', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'clusters-')),
    file = join(dir, 'inventory');
  try {
    const first = { ...host('first', 201), instance: 'east' };
    const next = { ...host('second', 201), target: 'dev@other.example.org' };
    await writeFile(file, JSON.stringify([next, first]));
    expect(await discoveredHosts(file, [first], 'east')).toEqual([]);
    expect(await discoveredHosts(file, [first], 'west')).toEqual([{ ...next, instance: 'west' }]);
  } finally {
    await rm(dir, { recursive: true });
  }
});
