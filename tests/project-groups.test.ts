import { expect, test } from 'vitest';
import { groupProjects } from '../server/project-groups';
import {
  projectForDirectory,
  projectHasId,
  projectHasPath,
  projectPaths,
} from '../src/lib/projects';
import type { Project } from '../src/lib/types';
const repository = { commonDir: '/root/notebook/.git', root: '/root/notebook' };
const main: Project = {
  id: 'main',
  host: 'tax',
  name: 'Notebook custom name',
  path: '/root/notebook',
  previews: ['https://games.example.test'],
  repository,
};
const worktree: Project = {
  id: 'branch',
  host: 'tax',
  name: 'notebook',
  path: '/root/.codex/worktrees/abc/notebook',
  previews: [],
  repository,
};
test('a custom alias name replaces a discovered folder label without splitting the repository', () => {
  const discovered = { ...main, name: 'notebook' };
  const alias = { ...worktree, id: 'alias', name: 'My Game', path: '/root/Game-Alias' };
  const [group] = groupProjects([discovered, alias]);
  expect(group.name).toBe('My Game');
  expect(group.id).toBe(main.id);
  expect(projectHasId(group, alias.id)).toBe(true);
  expect(projectPaths(group)).toContain(alias.path);
  expect(groupProjects([main, alias])[0].name).toBe(main.name);
});
test('groups by shared repository per host, preserves main settings, worktree IDs and tool directories', () => {
  const projects = groupProjects([
    worktree,
    main,
    {
      ...main,
      id: 'other',
      path: '/root/other/notebook',
      repository: { commonDir: '/root/other/notebook/.git', root: '/root/other/notebook' },
    },
    { ...main, id: 'other-host', host: 'other' },
  ]);
  expect(projects).toHaveLength(3);
  expect(projects[0].id).toBe('main');
  expect(projects[0].name).toBe('Notebook custom name');
  expect(projects[0].previews).toEqual(main.previews);
  expect(projectPaths(projects[0])).toEqual([worktree.path, main.path]);
  expect(projectHasId(projects[0], 'branch')).toBe(true);
  expect(projectHasPath(projects[0], 'tax', worktree.path)).toBe(true);
  expect(projectForDirectory(projects[0], worktree.path)).toMatchObject({
    id: 'branch',
    path: worktree.path,
    previews: [],
  });
  expect(
    groupProjects([
      { ...main, repository: undefined },
      { ...worktree, repository: undefined },
    ]),
  ).toHaveLength(2);
});
