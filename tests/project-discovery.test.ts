import { describe, it, expect, vi } from 'vitest';
import { ProjectDiscovery } from '../server/project-discovery.js';
import type { Project } from '../src/lib/types.js';
const host = {
  id: 'example-dev',
  name: 'Dev host',
  target: 'root@test',
  codex: '/root/codex',
  socket: '/root/socket',
  roots: ['/root'],
};
describe('automatic project discovery', () => {
  it('imports older pages, preserves preferences and skips invalid or inaccessible directories', async () => {
    const saved: Project = {
      id: 'saved',
      host: 'example-dev',
      name: 'Custom name',
      path: '/root/existing',
      previews: ['https://app.example.test'],
    };
    let projects = [saved];
    const validate = vi.fn(async (_host, path: string) => {
      if (path === '/root/gone') throw new Error('missing');
    });
    const request = vi
      .fn()
      .mockResolvedValueOnce({
        data: [
          { cwd: '/root/existing' },
          { cwd: '/root/new' },
          { cwd: '/root/new' },
          { cwd: '/root/../etc' },
          { cwd: '/root-other/project' },
          { cwd: '/root/gone' },
        ],
        nextCursor: 'older',
      })
      .mockResolvedValueOnce({ data: [{ cwd: '/root/older' }], nextCursor: null });
    const d = new ProjectDiscovery(
      () => projects,
      (p) => {
        projects = p;
      },
      validate,
    );
    await d.scan({ host, request });
    expect(projects.map((p) => p.path)).toEqual(['/root/existing', '/root/new', '/root/older']);
    expect(projects[0]).toEqual(saved);
    expect(request.mock.calls[1][1].cursor).toBe('older');
    expect(validate.mock.calls.map((c) => c[1])).toEqual([
      '/root/existing',
      '/root/new',
      '/root/gone',
      '/root/older',
    ]);
  });
  it('deduplicates concurrent scans and retains manual saves while validating', async () => {
    let projects: Project[] = [];
    let release!: () => void;
    const validate = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
    );
    const request = vi.fn().mockResolvedValue({ data: [{ cwd: '/root/new' }], nextCursor: null });
    const d = new ProjectDiscovery(
      () => projects,
      (p) => {
        projects = p;
      },
      validate,
    );
    const a = d.scan({ host, request }),
      b = d.scan({ host, request });
    await vi.waitFor(() => expect(validate).toHaveBeenCalledOnce());
    projects = [
      {
        id: 'manual',
        host: host.id,
        name: 'Manual name',
        path: '/root/new',
        previews: ['https://app.example.test'],
      },
    ];
    release();
    await Promise.all([a, b]);
    expect(request).toHaveBeenCalledOnce();
    expect(projects).toHaveLength(1);
    expect(projects[0].name).toBe('Manual name');
  });
  it('retries after offline hosts and keeps identical paths on different hosts separate', async () => {
    let projects: Project[] = [];
    const request = vi
      .fn()
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValue({ data: [{ cwd: '/root/new' }], nextCursor: null });
    const d = new ProjectDiscovery(
      () => projects,
      (p) => {
        projects = p;
      },
      async () => {},
    );
    await d.scan({ host, request });
    expect(projects).toHaveLength(0);
    await d.scan({ host, request });
    await d.scan({ host: { ...host, id: 'another' }, request });
    expect(projects.map((p) => p.host)).toEqual(['example-dev', 'another']);
    await d.scan({ host, request });
    expect(projects).toHaveLength(2);
  });
  it('stops safely during directory validation', async () => {
    let projects: Project[] = [];
    let release!: () => void;
    const validate = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
    );
    const d = new ProjectDiscovery(
      () => projects,
      (p) => {
        projects = p;
      },
      validate,
    );
    const run = d.scan({
      host,
      request: async () => ({ data: [{ cwd: '/root/new' }], nextCursor: null }),
    });
    await vi.waitFor(() => expect(validate).toHaveBeenCalledOnce());
    d.close();
    release();
    await run;
    expect(projects).toEqual([]);
  });
});
it('enriches existing worktrees and discovers the main root without losing saved settings', async () => {
  const repository = { commonDir: '/root/notebook/.git', root: '/root/notebook' };
  let projects: Project[] = [
    {
      id: 'branch',
      host: host.id,
      name: 'My branch',
      path: '/root/.codex/worktrees/a/notebook',
      previews: ['https://games.example.test'],
    },
  ];
  const validate = vi.fn(async () => ({ repository }));
  const d = new ProjectDiscovery(
    () => projects,
    (p) => {
      projects = p;
    },
    validate,
  );
  const request = vi
    .fn()
    .mockResolvedValue({ data: [{ cwd: projects[0].path }], nextCursor: null });
  await d.scan({ host, request });
  expect(projects).toHaveLength(2);
  expect(projects[0]).toMatchObject({
    id: 'branch',
    name: 'My branch',
    previews: ['https://games.example.test'],
    repository,
  });
  expect(projects[1].path).toBe('/root/notebook');
  await d.scan({ host, request });
  expect(validate).toHaveBeenCalledTimes(2);
});
