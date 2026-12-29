import { test, expect, vi } from 'vitest';
import Fastify from 'fastify';
import { registerPlugins } from '../server/plugins.js';
import { installed } from '../plugins/server.js';
import { workspaceCatalog } from '../server/workspaces.js';

test('configuration selects only compiled plugins and cannot import files', async () => {
  const app = Fastify(),
    connection = vi.fn();
  const context = { dataDir: '.', projectViews: () => [], connection };
  try {
    expect(registerPlugins(app, [], context)).toEqual([]);
    expect(() => registerPlugins(app, ['../unknown'], context)).toThrow('Unknown workspace plugin');
    expect(connection).not.toHaveBeenCalled();
    expect(new Set(installed.map((p) => p.id)).size).toBe(installed.length);
  } finally {
    await app.close();
  }
});
test('plugin tabs persist even with no plugin implementation installed', () => {
  const widgets = [{ id: 'widget:demo', kind: 'plugin:example', projectId: 'demo' }];
  const layout = { id: 'l', name: 'Main', sessions: [], active: '', geometry: null, widgets };
  const catalog = workspaceCatalog.parse({
    selectedWorkspace: 'w',
    selectedLayout: 'l',
    workspaces: [{ id: 'w', name: 'Main', layouts: [layout] }],
  });
  expect(catalog.workspaces[0].layouts[0].widgets).toEqual(widgets);
});
