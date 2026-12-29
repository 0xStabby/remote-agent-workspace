import type { Project } from './types';
export const projectPaths = (p: Project) => p.locations?.map((l) => l.path) || [p.path];
export const projectHasPath = (p: Project, host: string, path: string) =>
  p.host === host && projectPaths(p).includes(path);
export const projectHasId = (p: Project, id: string) =>
  p.id === id || !!p.locations?.some((l) => l.id === id);
export function projectForDirectory(project: Project, path: string): Project {
  const location = project.locations?.find((l) => l.path === path);
  return location ? { ...project, ...location } : project;
}
