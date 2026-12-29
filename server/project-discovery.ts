import type { Operation } from './adapters/types.js';
import { randomUUID } from 'node:crypto';
import { posix } from 'node:path';
import type { Host } from './rpc.js';
import type { Project } from '../src/lib/types.js';

type Page = { data: Array<{ cwd: string }>; nextCursor?: string | null };
type Source = { host: Host; request(method: Operation, params: unknown): Promise<Page> };

// Read only session metadata. Existing project preferences always win.
export class ProjectDiscovery {
  private running = new Map<string, Promise<void>>();
  private stopped = false;
  private checked = new Map<string, number>();
  constructor(
    private projects: () => Project[],
    private save: (projects: Project[]) => void,
    private validate: (host: Host, path: string) => Promise<unknown>,
  ) {}
  scan(source: Source): Promise<void> {
    if (this.stopped) return Promise.resolve();
    const pending = this.running.get(source.host.id);
    if (pending) return pending;
    const job = this.discover(source).finally(() => this.running.delete(source.host.id));
    this.running.set(source.host.id, job);
    return job;
  }
  close() {
    this.stopped = true;
  }
  private async inspect(host: Host, path: string) {
    if (this.stopped || !path?.startsWith('/')) return;
    const normalized = posix.normalize(path);
    if (
      !host.roots.some(
        (root) =>
          normalized === root || normalized.startsWith(root.endsWith('/') ? root : root + '/'),
      )
    )
      return;
    const key = host.id + ':' + path;
    if (Date.now() - (this.checked.get(key) || 0) < 600000) return;
    let info: { repository?: Project['repository'] };
    try {
      info = ((await this.validate(host, path)) as typeof info) || {};
    } catch {
      return;
    }
    if (this.stopped) return;
    this.checked.set(key, Date.now());
    const current = this.projects(),
      existing = current.find((p) => p.host === host.id && p.path === path);
    const saved: Project = existing
      ? { ...existing, repository: info.repository }
      : {
          id: randomUUID(),
          host: host.id,
          name: posix.basename(normalized) || host.name,
          path,
          previews: [],
          repository: info.repository,
        };
    if (!existing) this.save([...current, saved]);
    else if (JSON.stringify(existing.repository) !== JSON.stringify(saved.repository))
      this.save(current.map((p) => (p.id === saved.id ? saved : p)));
    if (info.repository && info.repository.root !== path)
      await this.inspect(host, info.repository.root);
  }
  private async discover(source: Source) {
    const { host } = source,
      paths = new Set<string>(),
      cursors = new Set<string>();
    // Enrich existing records too: grouping must work for projects already saved
    // before repository identity was introduced, without deleting preferences.
    for (const p of this.projects().filter((p) => p.host === host.id))
      await this.inspect(host, p.path);
    let cursor: string | undefined;
    do {
      if (this.stopped) return;
      let page: Page;
      try {
        page = await source.request('listSessions', {
          limit: 100,
          cursor,
          archived: false,
          sourceKinds: [],
          modelProviders: [],
        });
      } catch {
        return;
      }
      for (const thread of page.data) {
        if (!paths.has(thread.cwd)) {
          paths.add(thread.cwd);
          await this.inspect(host, thread.cwd);
        }
      }
      cursor = page.nextCursor || undefined;
      if (cursor && cursors.has(cursor)) return;
      if (cursor) cursors.add(cursor);
    } while (cursor);
  }
}
