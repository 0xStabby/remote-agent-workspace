import type { Project } from './types';
import { projectPaths } from './projects';
export type ProjectActivity = {
  latest: number;
  attention: number;
  unread: number;
  running: number;
};
export const PROJECT_ACTIVITY_CACHE = 'workspace-project-activity-v1';
export const activityKey = (project: Project) =>
  JSON.stringify([project.id, project.host, ...projectPaths(project).sort()]);
export function readProjectActivity(): Record<string, ProjectActivity> {
  try {
    const value = JSON.parse(localStorage.getItem(PROJECT_ACTIVITY_CACHE) || '{}');
    if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
    return Object.fromEntries(
      Object.entries(value)
        .slice(0, 500)
        .filter(
          ([key, v]: [string, any]) =>
            key.length < 4000 &&
            v &&
            ['latest', 'attention', 'unread', 'running'].every(
              (k) => Number.isFinite(v[k]) && v[k] >= 0,
            ),
        )
        .map(([key, v]: [string, any]) => [
          key,
          { latest: v.latest, attention: v.attention, unread: v.unread, running: v.running },
        ]),
    );
  } catch {
    return {};
  }
}
