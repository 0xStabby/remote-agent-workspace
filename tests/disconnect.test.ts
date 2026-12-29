import { test, expect, vi } from 'vitest';
import Fastify from 'fastify';
import websocket from '@fastify/websocket';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { Store } from '../server/store.js';
import { CodexConnection } from '../server/rpc.js';
import { workspaceRoutes } from '../server/api.js';
import { Terminals } from '../server/terminals.js';

test.each(['manual', 'expiry'])(
  'inventory refresh %s detaches only the pinned guest and reconnects after manager verification',
  async (mode) => {
    const dir = mkdtempSync(join(tmpdir(), 'guest-')),
      store = new Store(dir),
      app = Fastify();
    const status = join(dir, 'status'),
      file = join(status, 'cloud-hosts.json');
    mkdirSync(status);
    mkdirSync(join(dir, 'requests'));
    vi.spyOn(CodexConnection.prototype, 'connect').mockResolvedValue();
    const detach = vi.spyOn(Terminals.prototype, 'detach');
    const guest = {
      id: 'demo',
      name: 'demo',
      target: 'user@192.0.2.5',
      roots: ['/repos'],
      codex: '/codex',
      socket: '/socket',
      pinOnly: true as const,
      knownHosts: join(status, randomUUID() + '.known_hosts'),
    };
    const publish = (data: unknown) => writeFileSync(file, JSON.stringify(data));
    try {
      await app.register(websocket);
      publish([guest]);
      const { connections, refreshHosts } = await workspaceRoutes(
        app,
        {
          origin: 'http://localhost',
          port: 4319,
          bind: '127.0.0.1',
          dataDir: dir,
          catalogueFile: join(dir, 'missing'),
          projects: [],
          hosts: [{ ...guest, id: 'other', target: 'user@192.0.2.7' }],
          machineProviders: [{ id: 'lab', label: 'Lab', provider: 'proxmox', queue: dir }],
        },
        store,
        () => true,
      );
      const first = connections.get('demo')!,
        other = connections.get('other');
      const close = vi.spyOn(first, 'close');
      for (const rows of [
        [],
        [{}],
        [guest, { ...guest, disconnected: true }],
        [{ ...guest, disconnected: true, target: 'user@192.0.2.6' }],
      ]) {
        publish(rows);
        await refreshHosts();
        expect(connections.get('demo')).toBe(first);
      }
      publish([
        mode === 'manual'
          ? { ...guest, disconnected: true }
          : { ...guest, expiresAt: Date.now() - 1000 },
      ]);
      await refreshHosts();
      await refreshHosts();
      expect(connections.has('demo')).toBe(false);
      expect(close).toHaveBeenCalledTimes(1);
      expect(detach).toHaveBeenCalledExactlyOnceWith('demo');
      expect(connections.get('other')).toBe(other);
      publish([guest]);
      await refreshHosts();
      expect(connections.get('demo')?.host).toEqual({ ...guest, instance: 'lab' });
      expect(connections.get('demo')).not.toBe(first);
    } finally {
      await app.close();
      store.close();
      vi.restoreAllMocks();
      rmSync(dir, { recursive: true, force: true });
    }
  },
);
