// Keep credentials and arbitrary transport options out of the request.
export function cloneSource(value: string, allowed: string[]) {
  if (value.length > 512 || /\s/.test(value)) return;
  const match =
    /^(?:https:\/\/([a-z0-9.-]+)\/|git@([a-z0-9.-]+):|ssh:\/\/git@([a-z0-9.-]+)\/)([A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)+)$/.exec(
      value,
    );
  if (!match) return;
  const domain = match[1] || match[2] || match[3];
  const parts = match[4].split('/');
  if (!allowed.includes(domain) || parts.some((p) => p === '.' || p === '..' || p.startsWith('-')))
    return;
  return { domain, folder: parts.at(-1)!.replace(/\.git$/, '') };
}
export function cloneFolder(value: string) {
  return /^[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,99}$/.test(value) && !/\s/.test(value);
}
