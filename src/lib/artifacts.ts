export function artifactUrl(host: string, path: string, hash = '') {
  return `/hosts/${encodeURIComponent(host)}/files?path=${encodeURIComponent(path)}${hash}`;
}
export function localFileLink(href: string, base: string): { path: string; hash: string } | null {
  if (!href || href.startsWith('#') || href.startsWith('//') || /^[a-z][a-z\d+.-]*:/i.test(href))
    return null;
  try {
    const suffix = /:(\d+)(?::\d+)?$/.exec(href),
      clean = suffix ? href.slice(0, suffix.index) : href;
    const u = new URL(clean, 'file://' + (base.endsWith('/') ? base : base + '/'));
    return { path: decodeURIComponent(u.pathname), hash: suffix ? '#L' + suffix[1] : u.hash };
  } catch {
    return null;
  }
}
export function conversationFileHref(href: string | undefined, host: string, cwd?: string) {
  if (!href) return href;
  if (
    href.startsWith('/') &&
    !/^\/(?:home|root|tmp|opt|mnt|workspace|workspaces|var|Users)\//.test(href)
  )
    return href;
  if (!href.startsWith('/') && !cwd) return href;
  const file = localFileLink(href, cwd || '/');
  return file ? artifactUrl(host, file.path, file.hash) : href;
}
