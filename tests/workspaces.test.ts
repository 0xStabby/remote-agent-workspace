import { consolidateWorkspaces } from '../server/workspace-migration';
import { test, expect } from 'vitest';
import Fastify from 'fastify';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../server/store';
import {
  workspaceSettingsRoutes,
  workspaceCatalog,
  archiveWorkspaceConversation,
} from '../server/workspaces';
test('shared layouts persist, exclude transcript bodies and reject stale writes and invalid selections', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cw-workspaces-')),
    store = new Store(dir),
    app = Fastify();
  workspaceSettingsRoutes(app, store);
  app.setErrorHandler((_e, _r, reply) => reply.code(400).send({ error: 'Invalid request' }));
  const container = JSON.stringify({
    version: 1,
    model: {
      layout: {
        type: 'row',
        children: [
          { type: 'tabset', children: [{ type: 'tab', id: 'w', component: 'container' }] },
        ],
      },
    },
  });
  const catalog = {
    geometry: container,
    selectedWorkspace: 'w',
    selectedLayout: 'l',
    workspaces: [
      {
        id: 'w',
        name: 'Personal',
        layouts: [
          {
            id: 'l',
            name: 'Default',
            active: 'host:one',
            geometry: null,
            sessions: [
              {
                id: 'one',
                host: 'host',
                cwd: '/project',
                name: 'One',
                createdAt: 1,
                updatedAt: 1,
                canAcceptDirectInput: null,
                turns: [{ text: 'private transcript' }],
                preview: 'private preview',
              },
            ],
          },
        ],
      },
    ],
  };
  try {
    expect((await app.inject('/api/workspaces')).json()).toEqual({ revision: 0, catalog: null });
    const save = () =>
      app.inject({ method: 'POST', url: '/api/workspaces', payload: { revision: 0, catalog } });
    expect((await save()).statusCode).toBe(200);
    expect((await save()).statusCode).toBe(409);
    const result = (await app.inject('/api/workspaces')).json();
    expect(result.revision).toBe(1);
    expect(JSON.parse(result.catalog.geometry)).toEqual(JSON.parse(container));
    expect(JSON.stringify(result)).not.toMatch(/private transcript|private preview|turns/);
    expect(store.get('workspace-catalog')).toEqual(result);
    catalog.selectedLayout = 'missing';
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/workspaces',
          payload: { revision: 1, catalog },
        })
      ).statusCode,
    ).toBe(400);
    expect((await app.inject('/api/workspaces')).json()).toEqual(result);
  } finally {
    await app.close();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('widget settings validate kinds and IDs and keep only project references', () => {
  const catalog = {
    selectedWorkspace: 'w',
    selectedLayout: 'l',
    workspaces: [
      {
        id: 'w',
        name: 'Personal',
        layouts: [
          {
            id: 'l',
            name: 'Tools',
            active: '',
            geometry: JSON.stringify({
              version: 1,
              model: {
                layout: {
                  type: 'row',
                  children: [
                    {
                      type: 'tabset',
                      children: [{ type: 'tab', id: 'widget:git', component: 'tool' }],
                    },
                  ],
                },
              },
            }),
            sessions: [],
            widgets: [
              { id: 'widget:git', kind: 'Git', projectId: 'worktree', output: 'private output' },
            ],
          },
        ],
      },
    ],
  };
  const parsed = workspaceCatalog.parse(catalog);
  expect(parsed.workspaces[0].layouts[0].widgets).toEqual([
    { id: 'widget:git', kind: 'Git', projectId: 'worktree' },
  ]);
  catalog.workspaces[0].layouts[0].widgets.push({ ...catalog.workspaces[0].layouts[0].widgets[0] });
  expect(workspaceCatalog.safeParse(catalog).success).toBe(false);
});

test('consolidation preserves unique conversations, selection and tools, backs up once, and blocks old clients', async () => {
  const session = (id: string) => ({
    id,
    host: 'h',
    cwd: '/project',
    name: id,
    createdAt: 1,
    updatedAt: 1,
  });
  const original = {
    selectedWorkspace: 'w',
    selectedLayout: 'b',
    workspaces: [
      {
        id: 'w',
        name: 'Personal',
        geometry: null,
        layouts: [
          {
            id: 'a',
            name: 'Imported tabs',
            sessions: [session('one'), session('two')],
            active: 'h:one',
            geometry: null,
          },
          {
            id: 'b',
            name: 'Imported tabs',
            sessions: [session('two'), session('three')],
            widgets: [{ id: 'tool', kind: 'Files', projectId: 'p' }],
            active: 'h:three',
            geometry: null,
          },
        ],
      },
    ],
  };
  const merged = consolidateWorkspaces(original);
  expect(original.workspaces[0].layouts).toHaveLength(2);
  expect(merged.workspaces[0].layouts).toHaveLength(1);
  expect(merged.workspaces[0].layouts[0].sessions.map((s: any) => s.id)).toEqual([
    'one',
    'two',
    'three',
  ]);
  expect(merged.workspaces[0].layouts[0].active).toBe('h:three');
  expect(merged.selectedLayout).toBe('b');
  expect(consolidateWorkspaces(merged)).toBe(merged);
  const dir = mkdtempSync(join(tmpdir(), 'cw-migrate-')),
    store = new Store(dir),
    app = Fastify();
  store.set('workspace-catalog', { revision: 4, catalog: original });
  workspaceSettingsRoutes(app, store);
  try {
    const saved = (await app.inject('/api/workspaces')).json();
    expect(saved.revision).toBe(5);
    expect(saved.catalog.structureVersion).toBe(2);
    expect(saved.catalog.workspaces[0].layouts[0].widgets).toHaveLength(1);
    expect(store.get('workspace-catalog-before-conversation-tools-v2')).toEqual({
      revision: 4,
      catalog: original,
    });
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/workspaces',
          payload: { revision: 5, catalog: original },
        })
      ).statusCode,
    ).toBe(409);
    expect(
      (await app.inject({ method: 'POST', url: '/api/workspaces', payload: saved })).statusCode,
    ).toBe(200);
  } finally {
    await app.close();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
test('conversation tools validate ownership and strip tool contents', () => {
  const catalog = {
    structureVersion: 2,
    selectedWorkspace: 'w',
    selectedLayout: 'l',
    workspaces: [
      {
        id: 'w',
        name: 'Personal',
        layouts: [
          {
            id: 'l',
            name: 'Conversations',
            active: 'h:one',
            geometry: null,
            sessions: [{ host: 'h', id: 'one', cwd: '/p', createdAt: 1, updatedAt: 1 }],
            conversationTools: {
              'h:one': {
                widgets: [{ id: 'git', kind: 'Git', projectId: 'p', output: 'private' }],
                geometry: null,
              },
            },
          },
        ],
      },
    ],
  };
  expect(JSON.stringify(workspaceCatalog.parse(catalog))).not.toContain('private');
  catalog.workspaces[0].layouts[0].sessions = [];
  expect(workspaceCatalog.safeParse(catalog).success).toBe(false);
});

test('group membership rejects missing, repeated or nested members', () => {
  const catalog: any = {
    structureVersion: 2,
    selectedWorkspace: 'w',
    selectedLayout: 'l',
    workspaces: [
      {
        id: 'w',
        name: 'Personal',
        layouts: [
          {
            id: 'l',
            name: 'Conversations',
            active: 'h:b',
            geometry: null,
            sessions: ['a', 'b', 'c'].map((id) => ({
              host: 'h',
              id,
              cwd: '/p',
              createdAt: 1,
              updatedAt: 1,
            })),
            conversationTools: {
              'h:a': { widgets: [], geometry: null, members: ['h:b'], name: 'Shared work' },
            },
          },
        ],
      },
    ],
  };
  expect(workspaceCatalog.safeParse(catalog).success).toBe(true);
  const tools = catalog.workspaces[0].layouts[0].conversationTools;
  tools['h:c'] = { widgets: [], geometry: null, members: ['h:b'] };
  expect(workspaceCatalog.safeParse(catalog).success).toBe(false);
  delete tools['h:c'];
  tools['h:a'].members = ['h:missing'];
  expect(workspaceCatalog.safeParse(catalog).success).toBe(false);
  tools['h:a'].members = ['h:b'];
  tools['h:b'] = { widgets: [], geometry: null };
  expect(workspaceCatalog.safeParse(catalog).success).toBe(false);
});

test('archive cleanup is persisted once and promotes surviving group members', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cw-archive-')),
    store = new Store(dir);
  const session = (id: string) => ({ id, host: 'h', cwd: '/p', createdAt: 1, updatedAt: 1 });
  const catalog = workspaceCatalog.parse({
    structureVersion: 2,
    selectedWorkspace: 'w',
    selectedLayout: 'l',
    workspaces: [
      {
        id: 'w',
        name: 'Personal',
        layouts: [
          {
            id: 'l',
            name: 'Chats',
            active: 'h:a',
            geometry: null,
            sessions: [session('a'), session('b')],
            conversationTools: {
              'h:a': {
                members: ['h:b'],
                name: 'Group',
                widgets: [{ id: 'files', kind: 'Files', projectId: 'p' }],
                geometry: null,
              },
            },
          },
        ],
      },
    ],
  });
  try {
    store.set('workspace-catalog', { revision: 4, catalog });
    const result = archiveWorkspaceConversation(store, 'h:a')!;
    expect(result.revision).toBe(5);
    const l = result.catalog.workspaces[0].layouts[0];
    expect(l.sessions.map((s) => s.id)).toEqual(['b']);
    expect(l.active).toBe('h:b');
    expect(l.conversationTools?.['h:b'].widgets).toHaveLength(1);
    expect(l.conversationTools?.['h:a']).toBeUndefined();
    expect(workspaceCatalog.safeParse(result.catalog).success).toBe(true);
    expect(archiveWorkspaceConversation(store, 'h:a')!.revision).toBe(5);
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('more than 100 conversations persist with flat tabs and large groups', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cw-many-tabs-')),
    store = new Store(dir),
    app = Fastify();
  workspaceSettingsRoutes(app, store);
  const sessions = Array.from({ length: 250 }, (_, i) => ({
    id: 's' + i,
    host: 'h',
    cwd: '/p',
    createdAt: 1,
    updatedAt: 1,
  }));
  const geometry = JSON.stringify({
    version: 1,
    model: {
      layout: {
        type: 'row',
        children: [
          {
            type: 'tabset',
            children: sessions.map((s) => ({
              type: 'tab',
              id: 'h:' + s.id,
              component: 'conversation',
            })),
          },
        ],
      },
    },
  });
  const layout = {
    id: 'l',
    name: 'Conversations',
    sessions,
    geometry,
    active: 'h:s0',
    conversationTools: {} as Record<string, unknown>,
  };
  const catalog = {
    structureVersion: 2,
    selectedWorkspace: 'w',
    selectedLayout: 'l',
    workspaces: [{ id: 'w', name: 'Personal', layouts: [layout] }],
  };
  try {
    for (let revision = 0; revision < 2; revision++) {
      if (revision)
        layout.conversationTools = {
          'h:s0': { widgets: [], geometry, members: sessions.slice(1).map((s) => 'h:' + s.id) },
        };
      const result = await app.inject({
        method: 'POST',
        url: '/api/workspaces',
        payload: { revision, catalog },
      });
      expect(result.statusCode).toBe(200);
      const saved = (await app.inject('/api/workspaces')).json();
      expect(saved.catalog).toEqual(catalog);
      expect(saved.revision).toBe(revision + 1);
    }
  } finally {
    await app.close();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
