import { useCallback, useEffect, useState } from 'react';
export type Route =
  | { kind: 'explore'; view: 'map' | 'wall' | 'atlas' | 'timeline' }
  | { kind: 'file'; host: string; filePath: string }
  | { kind: 'board' | 'workspaces' | 'missing' }
  | { kind: 'project'; projectId: string }
  | { kind: 'session'; host: string; threadId: string };
export function sessionPath(s: { host: string; id: string }) {
  return `/hosts/${encodeURIComponent(s.host)}/sessions/${encodeURIComponent(s.id)}`;
}
export function projectPath(p: { id: string }) {
  return `/projects/${encodeURIComponent(p.id)}`;
}
export function parseRoute(url: string): Route {
  const [path, search = ''] = url.split('?');
  const file = /^\/hosts\/([^/]+)\/files\/?$/.exec(path);
  if (file)
    return {
      kind: 'file',
      host: decodeURIComponent(file[1]),
      filePath: new URLSearchParams(search).get('path') || '',
    };
  if (/^\/(home|root|tmp|opt|mnt|workspace|var|Users)\//.test(path))
    return { kind: 'file', host: '', filePath: decodeURIComponent(path) };
  const explore = new URLSearchParams(search).get('explore');
  if (
    path === '/' &&
    (explore === 'map' || explore === 'wall' || explore === 'atlas' || explore === 'timeline')
  )
    return { kind: 'explore', view: explore };
  if (path === '/') return { kind: 'board' };
  if (path === '/workspaces') return { kind: 'workspaces' };
  const project = /^\/projects\/([^/]+)\/?$/.exec(path);
  if (project)
    try {
      return { kind: 'project', projectId: decodeURIComponent(project[1]) };
    } catch {}
  const match = /^\/hosts\/([^/]+)\/sessions\/([^/]+)\/?$/.exec(path);
  if (match)
    try {
      return {
        kind: 'session',
        host: decodeURIComponent(match[1]),
        threadId: decodeURIComponent(match[2]),
      };
    } catch {}
  return { kind: 'missing' };
}
export function ordinaryClick(e: React.MouseEvent<HTMLAnchorElement>) {
  return e.button === 0 && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey;
}
export function useRoute() {
  const [path, setPath] = useState(() => location.pathname + location.search);
  useEffect(() => {
    const pop = () => setPath(location.pathname + location.search);
    window.addEventListener('popstate', pop);
    return () => window.removeEventListener('popstate', pop);
  }, []);
  // Keep reload/deep links on the same conversation in the installed portrait shell.
  useEffect(() => {
    try {
      if (
        window.parent !== window &&
        window.parent.location.origin === location.origin &&
        window.parent.document.documentElement.classList.contains('portrait-shell')
      )
        window.parent.history.replaceState(null, '', path);
    } catch {}
  }, [path]);
  const navigate = useCallback((next: string) => {
    if (location.pathname + location.search !== next) {
      history.pushState(null, '', next);
      setPath(next);
    }
  }, []);
  return { route: parseRoute(path), path, navigate };
}
