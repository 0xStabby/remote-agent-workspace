import { expect, test } from 'vitest';
import { configSchema, hostSchema } from '../server/config.js';
import { Catalogue } from '../server/catalogue.js';
import example from '../ops/config.example.json';
import host from '../ops/host.example.json';

test('first launch requires no external infrastructure or private integrations', async () => {
  const config = configSchema.parse(example);
  expect(config.hosts).toEqual([]);
  expect(config.plugins).toEqual([]);
  expect(config.defaultPermission).toBe('workspace');
  expect(config.capacityRecovery).toBe(false);
  expect(config.machineQueue).toBeUndefined();
  expect(config.hostsFile).toBeUndefined();
  expect(config.catalogueFile).toBeUndefined();
  expect(await new Catalogue().refresh()).toMatchObject({ entries: [], stale: false, error: null });
  expect(hostSchema.parse(host)).toEqual(host);
  expect(configSchema.safeParse({ ...example, hosts: [host, host] }).success).toBe(false);
});
test('plain HTTP is restricted to loopback and origins cannot include credentials or paths', () => {
  for (const origin of [
    'not a url',
    'http://host.example',
    'ftp://localhost',
    'https://owner@host.example',
    'https://host.example/path',
    'https://host.example/?query',
  ]) {
    expect(configSchema.safeParse({ ...example, origin }).success).toBe(false);
  }
  expect(
    configSchema.safeParse({ ...example, origin: 'https://workspace.example.org' }).success,
  ).toBe(true);
  expect(configSchema.safeParse({ ...example, bind: '0.0.0.0' }).success).toBe(false);
});
