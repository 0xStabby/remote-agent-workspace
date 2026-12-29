import type { Project } from '../src/lib/types.js';

// Group by verified Git common directory on the same host, never by display name.
// Keep raw project records/IDs so bookmarks and per-worktree file tools still work.
export function groupProjects(projects: Project[]): Project[] {
  const groups = new Map<string, Project[]>();
  for (const project of projects) {
    const key = JSON.stringify([
      project.host,
      project.repository ? 'git' : 'path',
      project.repository?.commonDir || project.path,
    ]);
    const group = groups.get(key) || [];
    group.push(project);
    groups.set(key, group);
  }
  return [...groups.values()].map((members) => {
    const base = members.find((p) => p.path === p.repository?.root) || members[0];
    // A user-named alias should not disappear behind an auto-discovered folder name.
    // An explicitly named main checkout still owns the group's display name.
    const custom = members.find((p) => p.name !== p.path.split('/').filter(Boolean).at(-1));
    const name =
      base.name === base.path.split('/').filter(Boolean).at(-1)
        ? custom?.name || base.name
        : base.name;
    return {
      ...base,
      name,
      locations: members.map(({ id, name, path, previews }) => ({ id, name, path, previews })),
    };
  });
}
