import { agentUpdates } from './agent-updates.js';
import { cloneRoutes, defaultCloneHosts } from './clone.js';
import { resourceRoutes } from './resources.js';
import { providerBindings } from './providers.js';
import { sshRegistration } from './ssh-registration.js';
import { site } from '../plugins/server.js';
import { machineRoutes } from './machines.js';
import { historyPage } from './history-pages.js';
import { videoRoutes } from './videos.js';
import { linkPreviewRoutes } from './link-previews.js';
import { goalRoutes } from './goals.js';
import { searchConversations } from './conversation-search.js';
import { CapacityRecovery, recoveryFile } from './capacity-recovery.js';
import { join } from 'node:path';
import { sessionPreview } from './session-preview.js';
import {
  exploreStateRoutes,
  recordExploreActivity,
  removeExplorePin,
  readExplore,
  legacyReading,
} from './explore-state.js';
import { registerPlugins } from './plugins.js';
import { artifactRoutes } from './artifacts.js';
import { galleryReader, galleryBytes } from './gallery.js';
import { forkThread } from './fork-thread.js';
import { workspaceSettingsRoutes, archiveWorkspaceConversation } from './workspaces.js';
import type { FastifyInstance } from 'fastify';
import type { WebSocket } from 'ws';
import { z } from 'zod';
import type { Config } from './config.js';
import { Store } from './store.js';
import type { Host } from './rpc.js';
import { harnesses } from './adapters/index.js';
import { HistoryNotStarted, NoActiveTurn, type HarnessConnection } from './adapters/types.js';
import { discoveredHosts, sameHost } from './host-discovery.js';
import { Catalogue } from './catalogue.js';
import { remote } from './remote.js';
import { permissionModes, permissionSettings } from '../src/lib/permissions.js';
import { attachmentsSchema, messageInput } from './message-input.js';
import { readImage } from './images.js';
import { Terminals } from './terminals.js';
import { groupProjects } from './project-groups.js';
import { projectHasId, projectPaths } from '../src/lib/projects.js';
import { ProjectDiscovery } from './project-discovery.js';
import type { ThreadStartResponse } from './protocol-0.154/v2/ThreadStartResponse.js';
import type { Project } from '../src/lib/types.js';
export async function workspaceRoutes(
  app: FastifyInstance,
  config: Config,
  store: Store,
  sessionValid: (r: any) => unknown,
) {
  workspaceSettingsRoutes(app, store);
  const connections = new Map<string, HarnessConnection>();
  const clients = new Set<WebSocket>();
  const attached = new Map<string, Set<string>>();
  const catalogue = new Catalogue(config.catalogueFile);
  const terminals = new Terminals();
  linkPreviewRoutes(app, undefined, site.previews?.(catalogue, config.catalogueFile));
  // A new thread is already attached by thread/start, but has no rollout until its first turn.
  const freshThreads = new Map<string, { epoch: number; response: ThreadStartResponse }>();
  const rememberAttached = (host: string, id: string) => {
    let set = attached.get(host);
    if (!set) {
      set = new Set();
      attached.set(host, set);
    }
    set.add(id);
  };
  const projects = () => store.get<Project[]>('projects') || config.projects;
  const projectViews = () => groupProjects(projects());
  const connection = (id: string) => {
    const c = connections.get(id);
    if (!c) throw new Error('Unknown host');
    return c;
  };
  agentUpdates(app, connection);
  const plugins = registerPlugins(app, config.plugins, {
    dataDir: config.dataDir,
    projectViews,
    connection,
  });
  artifactRoutes(app, (id) => connection(id).host, projects);
  goalRoutes(app, connection);
  const videoInput = videoRoutes(app, config.dataDir, (id) => connection(id).host);
  const broadcast = (message: unknown) => {
    const data = JSON.stringify({ v: 1, ...(message as object) });
    for (const c of clients) {
      if (c.bufferedAmount > 4 * 1024 * 1024) c.close(1013, 'Slow consumer; reconnect');
      else if (c.readyState === 1) c.send(data);
    }
  };
  exploreStateRoutes(app, store, (state) => broadcast({ type: 'explore-state', state }));
  const discovery = new ProjectDiscovery(
    projects,
    (list) => {
      store.set('projects', list);
      broadcast({ type: 'projects', projects: groupProjects(list) });
    },
    (host, path) => remote(host, path, { op: 'projectInfo' }),
  );
  const hostViews = () =>
    [...connections.values()].map(({ host: h, state, epoch }) => {
      const { id: harness, operations } = harnesses.get(h.harness);
      return {
        id: h.id,
        harness,
        operations,
        name: h.name,
        target: h.target,
        vmid: h.vmid,
        instance: h.instance,
        agentAccess: h.agentAccess,
        guestProfile: h.guestProfile,
        roots: h.roots,
        state,
        epoch,
      };
    });
  const recoveryState = recoveryFile(join(config.dataDir, 'capacity-recovery.json'));
  const recovery = new CapacityRecovery(
    recoveryState.state,
    recoveryState.save,
    (host, threadId, status) =>
      console.info(JSON.stringify({ event: 'capacity-recovery', host, threadId, status })),
  );
  const recoveryTimer =
    config.capacityRecovery &&
    setInterval(() => {
      for (const c of connections.values())
        if (!c.host.harness || c.host.harness === 'codex') void recovery.scan(c);
    }, 15000);
  const pending = () =>
    [...connections].flatMap(([host, c]) =>
      [...c.requests.values()].map((r) => ({ ...r, host, epoch: c.epoch })),
    );
  function addHost(host: Host) {
    const id = host.id,
      c = harnesses.get(host.harness).create(host);
    connections.set(id, c);
    c.on('state', () => broadcast({ type: 'hosts', hosts: hostViews() }));
    c.on('event', (m) => {
      if (config.capacityRecovery) recovery.event(id, m);
      const activity = recordExploreActivity(store, id, m);
      if (activity) broadcast({ type: 'explore-state', state: activity });
      if (m.method === 'thread/archived' || m.method === 'thread/unarchived') {
        const state = removeExplorePin(
          store,
          id + ':' + m.params?.threadId,
          m.method === 'thread/archived',
        );
        if (state) broadcast({ type: 'explore-state', state });
      }
      if (m.method === 'turn/started' || m.method === 'thread/archived')
        freshThreads.delete(id + ':' + m.params?.threadId);
      if (m.method === 'thread/settings/updated') {
        const fresh = freshThreads.get(id + ':' + m.params?.threadId);
        const settings = m.params?.threadSettings as any;
        if (fresh && settings)
          Object.assign(fresh.response, {
            approvalPolicy: settings.approvalPolicy,
            sandbox: settings.sandboxPolicy,
          });
      }
      broadcast({
        type: 'event',
        host: id,
        message: m,
        ...(m.method === 'thread/archived'
          ? { workspaces: archiveWorkspaceConversation(store, id + ':' + m.params?.threadId) }
          : {}),
      });
    });
    c.on('request', () => broadcast({ type: 'requests', requests: pending() }));
    c.on('resolved', () => broadcast({ type: 'requests', requests: pending() }));
    c.on('ready', () => {
      if (!host.harness || host.harness === 'codex') void recovery.scan(c);
      void discovery.scan(c);
      for (const threadId of attached.get(id) || [])
        void c.request('resumeSession', { threadId, excludeTurns: true }).catch(() => {});
      broadcast({ type: 'resync', host: id });
    });
    void c.connect().catch(() => {});
  }
  for (const host of config.hosts) addHost(host);
  let scanningHosts = false,
    closed = false;
  async function refreshHosts() {
    if (scanningHosts || closed) return;
    scanningHosts = true;
    try {
      for (const { file, instance } of [
        { file: config.hostsFile, instance: undefined },
        ...providerBindings(config.machineQueue, config.machineProviders).sources.map(
          ({ queue, instance }) => ({
            file: join(queue, 'status', 'cloud-hosts.json'),
            instance,
          }),
        ),
      ]) {
        const hosts = await discoveredHosts(
          file,
          [...connections.values()].map((c) => c.host),
          instance,
          (host) => {
            const c = connections.get(host.id);
            if (
              closed ||
              !c ||
              !instance ||
              c.host.instance !== instance ||
              c.host.knownHosts !== host.knownHosts
            )
              return;
            connections.delete(host.id);
            terminals.detach(host.id);
            c.close();
            broadcast({ type: 'hosts', hosts: hostViews() });
            broadcast({ type: 'requests', requests: pending() });
          },
        );
        if (!closed)
          for (const host of hosts) {
            if (![...connections.values()].some((c) => sameHost(c.host, host))) addHost(host);
          }
      }
    } finally {
      scanningHosts = false;
    }
  }
  await refreshHosts();
  await catalogue.refresh();
  const refresh = setInterval(() => {
    void refreshHosts();
    void catalogue.refresh();
    for (const c of connections.values()) if (c.state === 'online') void discovery.scan(c);
  }, 60000);
  const readGallery = galleryReader(async (host, threadId, cursor) =>
    historyPage(connection(host), threadId, cursor),
  );
  const galleryQuery = z.object({
    host: z.string(),
    threadId: z.string(),
    cursor: z.string().optional(),
  });
  app.post('/api/gallery', async (r, reply) => {
    const b = galleryQuery.parse(r.body),
      fresh = freshThreads.get(b.host + ':' + b.threadId);
    const page =
      fresh && fresh.epoch === connection(b.host).epoch
        ? { images: [], nextCursor: null }
        : await readGallery(b.host, b.threadId, b.cursor, 'desc', !b.cursor);
    return reply.header('Cache-Control', 'no-store').send({
      nextCursor: page.nextCursor,
      images: page.images.map(({ data, path, ...image }) => ({
        ...image,
        url: path
          ? '/api/images?' + new URLSearchParams({ host: b.host, path })
          : '/api/gallery/image?' +
            new URLSearchParams({
              ...b,
              ...(page.pageCursor
                ? { cursor: page.pageCursor }
                : page.backwardsCursor
                  ? { cursor: page.backwardsCursor, direction: 'asc' }
                  : {}),
              id: image.id,
            }),
      })),
    });
  });
  app.get('/api/gallery/image', async (r, reply) => {
    const b = galleryQuery
        .extend({ id: z.string(), direction: z.enum(['asc', 'desc']).default('desc') })
        .parse(r.query),
      page = await readGallery(b.host, b.threadId, b.cursor, b.direction),
      image = page.images.find((i) => i.id === b.id);
    if (!image?.data)
      return reply.code(404).send({ error: 'Image unavailable; refresh the gallery.' });
    const { bytes, type } = galleryBytes(image.data);
    return reply
      .header('Cache-Control', 'private, max-age=60')
      .header('X-Content-Type-Options', 'nosniff')
      .type(type)
      .send(bytes);
  });
  app.get('/api/images', async (r, reply) => {
    const q = z
      .object({ host: z.string(), path: z.string().startsWith('/').max(4000) })
      .parse(r.query);
    const image = await readImage(connection(q.host).host, q.path);
    return reply
      .header('Cache-Control', 'no-store')
      .header('X-Content-Type-Options', 'nosniff')
      .type(image.type)
      .send(image.bytes);
  });
  const ssh = sshRegistration(
    app,
    config.sshCandidates ?? [],
    store,
    () => [...connections.values()].map((c) => c.host),
    addHost,
  );
  resourceRoutes(app, (id) => connections.get(id)?.host);
  const cloneHosts = config.cloneHosts ?? defaultCloneHosts;
  cloneRoutes(
    app,
    cloneHosts,
    (id) => {
      const c = connections.get(id);
      return c?.state === 'online' ? c.host : undefined;
    },
    projects,
    (list) => {
      store.set('projects', list);
      broadcast({ type: 'projects', projects: groupProjects(list) });
    },
  );
  machineRoutes(
    app,
    config.machineQueue,
    () => hostViews().flatMap((h) => [h.id, h.name.toLowerCase()]),
    config.machineProviders,
    config.sshCandidates ? ssh : undefined,
    cloneHosts,
  );
  app.get('/api/state', async () => ({
    plugins,
    defaultPermission: config.defaultPermission ?? 'workspace',
    hosts: hostViews(),
    projects: projectViews(),
    preferences: { ...(store.get('preferences') || {}), ...legacyReading(readExplore(store)) },
    requests: pending(),
  }));
  app.get('/api/catalogue', async () => catalogue.snapshot());
  app.post('/api/catalogue/refresh', async () => catalogue.refresh());
  app.post('/api/preferences', async (r) => {
    const b = z.record(z.string(), z.unknown()).parse(r.body);
    store.set('preferences', { ...b, ...legacyReading(readExplore(store)) });
    return { ok: true };
  });
  app.post('/api/projects/directories', async (r) => {
    const b = z
      .object({ host: z.string(), path: z.string().startsWith('/').max(4000) })
      .parse(r.body);
    return remote(connection(b.host).host, b.path, { op: 'directories' });
  });
  app.post('/api/projects', async (r) => {
    const b = z
      .object({
        id: z.string().min(1).max(100),
        host: z.string(),
        name: z.string().min(1).max(100),
        path: z.string().startsWith('/'),
        previews: z.array(z.string().url()).max(20),
      })
      .parse(r.body);
    const c = connection(b.host);
    const info = await remote(c.host, b.path, { op: 'projectInfo' });
    const existing = projects().find((p) => p.host === b.host && p.path === b.path);
    for (const url of b.previews)
      if (!existing?.previews.includes(url) && !catalogue.previewUrls().includes(url))
        throw new Error('Choose a ready private website from the catalogue');
    const saved = { ...existing, ...b, id: existing?.id || b.id, repository: info.repository };
    const list = projects().filter((p) => p.id !== saved.id);
    list.push(saved);
    store.set('projects', list);
    broadcast({ type: 'projects', projects: groupProjects(list) });
    return saved;
  });
  app.post('/api/projects/sessions', async (r) => {
    const b = z
      .object({
        project: z.string(),
        cursor: z.string().optional(),
        limit: z.number().int().min(1).max(60).default(60),
      })
      .parse(r.body);
    const p = projectViews().find((p) => projectHasId(p, b.project));
    if (!p) throw new Error('Project unavailable');
    const paths = projectPaths(p);
    return connection(p.host).request('listSessions', {
      cwd: paths.length === 1 ? paths[0] : paths,
      limit: b.limit,
      cursor: b.cursor,
      archived: false,
      sourceKinds: [],
      modelProviders: [],
      sortKey: 'updated_at',
    });
  });
  app.post('/api/sessions/search', async (r) => {
    const b = z
      .object({
        host: z.string(),
        cursor: z.string().max(10000).nullable().optional(),
        search: z.string().max(200).default(''),
        archived: z.boolean().optional(),
      })
      .parse(r.body);
    return searchConversations(connection(b.host), b);
  });
  app.post('/api/sessions/list', async (r) => {
    const b = z
      .object({
        host: z.string(),
        cursor: z.string().nullable().optional(),
        search: z.string().max(200).optional(),
        archived: z.boolean().optional(),
      })
      .parse(r.body);
    return connection(b.host).request('listSessions', {
      limit: 60,
      cursor: b.cursor,
      searchTerm: b.search,
      archived: b.archived || false,
      sourceKinds: [],
      modelProviders: [],
      sortKey: 'updated_at',
    });
  });
  app.post('/api/sessions/preview', async (r, reply) => {
    const b = z.object({ host: z.string(), threadId: z.string() }).parse(r.body);
    const fresh = freshThreads.get(b.host + ':' + b.threadId);
    const page = fresh ? { data: [] } : await historyPage(connection(b.host), b.threadId);
    return reply.header('Cache-Control', 'no-store').send(sessionPreview(page));
  });
  app.post('/api/sessions/read', async (r) => {
    const b = z.object({ host: z.string(), threadId: z.string() }).parse(r.body);
    return connection(b.host).request('readSession', { threadId: b.threadId, includeTurns: false });
  });
  // Page within turns so image-heavy history cannot disconnect other chats on the host.
  app.post('/api/sessions/open', async (r) => {
    const b = z.object({ host: z.string(), threadId: z.string() }).parse(r.body);
    const c = connection(b.host),
      key = b.host + ':' + b.threadId,
      fresh = freshThreads.get(key);
    const emptyPage = { data: [], nextCursor: null };
    if (fresh && fresh.epoch === c.epoch) return { ...fresh.response, initialTurnsPage: emptyPage };
    let out;
    try {
      out = await c.request('resumeSession', {
        threadId: b.threadId,
        excludeTurns: true,
        initialTurnsPage: { limit: 1, sortDirection: 'desc', itemsView: 'notLoaded' },
      });
    } catch (error) {
      // A thread can still be loaded by the daemon before its first rollout is written.
      if (!(error instanceof HistoryNotStarted)) throw error;
      const { thread } = await c.request('readSession', {
        threadId: b.threadId,
        includeTurns: false,
      });
      if (thread.id !== b.threadId || thread.status?.type !== 'idle') throw error;
      rememberAttached(b.host, b.threadId);
      return {
        ...fresh?.response,
        model: thread.model ?? fresh?.response.model,
        reasoningEffort: thread.reasoningEffort ?? fresh?.response.reasoningEffort,
        thread,
        initialTurnsPage: emptyPage,
      };
    }
    freshThreads.delete(key);
    rememberAttached(b.host, b.threadId);
    out.initialTurnsPage = await historyPage(c, b.threadId);
    if (out.initialTurnsPage)
      out.initialTurnsPage = await c.enrichHistory(b.threadId, out.initialTurnsPage, false);
    return out;
  });
  app.post('/api/sessions/history', async (r) => {
    const b = z
      .object({ host: z.string(), threadId: z.string(), cursor: z.string().nullable().optional() })
      .parse(r.body);
    const c = connection(b.host);
    const page = await historyPage(c, b.threadId, b.cursor);
    return c.enrichHistory(b.threadId, page, true);
  });
  app.post('/api/account/usage', async (r) => {
    const b = z.object({ host: z.string() }).parse(r.body);
    return connection(b.host).request('usage', undefined);
  });
  app.post('/api/account/usage/reset', async (r) => {
    const b = z
      .object({
        host: z.string(),
        idempotencyKey: z.string().uuid(),
        creditId: z.string().min(1).max(1000).optional(),
      })
      .parse(r.body);
    return connection(b.host).request('resetUsage', {
      idempotencyKey: b.idempotencyKey,
      ...(b.creditId ? { creditId: b.creditId } : {}),
    });
  });
  app.post('/api/models', async (r) => {
    const b = z.object({ host: z.string(), threadId: z.string().optional() }).parse(r.body);
    const c = connection(b.host);
    if (c.host.harness && c.host.harness !== 'codex') {
      if (!b.threadId) throw Error('Select a session to list models');
      return c.request('listModels', { threadId: b.threadId });
    }
    const data = [];
    let cursor: string | undefined;
    const seen = new Set<string>();
    do {
      const page = await c.request('listModels', cursor ? { cursor } : {});
      data.push(...page.data);
      cursor = page.nextCursor;
      if (cursor && (seen.has(cursor) || seen.size >= 50))
        throw Error('Incomplete Codex model list');
      if (cursor) seen.add(cursor);
    } while (cursor);
    return { data, nextCursor: null };
  });
  app.post('/api/preferences/model', async (r) => {
    const { model } = z.object({ model: z.string().min(1).max(200) }).parse(r.body);
    store.set('newChatModel', model);
    return { ok: true };
  });
  app.post('/api/sessions/new', async (r) => {
    const b = z
      .object({
        project: z.string(),
        model: z.string().optional(),
        permissionMode: z.enum(permissionModes).optional(),
      })
      .parse(r.body);
    const p = projects().find((x) => x.id === b.project);
    if (!p) throw new Error('Choose a saved project');
    const c = connection(p.host);
    const manual = c.host.harness && c.host.harness !== 'codex';
    const out = await c.request('createSession', {
      cwd: p.path,
      permissionMode:
        b.permissionMode ??
        (manual
          ? 'manual'
          : c.host.agentAccess && config.defaultPermission === 'full'
            ? 'workspace'
            : (config.defaultPermission ?? 'workspace')),
      model: b.model || (manual ? undefined : store.get('newChatModel')),
    });
    freshThreads.set(p.host + ':' + out.thread.id, { epoch: c.epoch, response: out });
    rememberAttached(p.host, out.thread.id);
    return { host: p.host, ...out };
  });
  app.post('/api/sessions/permissions', async (r) => {
    const b = z
      .object({ host: z.string(), threadId: z.string(), permissionMode: z.enum(permissionModes) })
      .parse(r.body);
    const settings = permissionSettings(b.permissionMode);
    await connection(b.host).request('updateSettings', { threadId: b.threadId, ...settings });
    const fresh = freshThreads.get(b.host + ':' + b.threadId);
    if (fresh)
      Object.assign(fresh.response, {
        approvalPolicy: settings.approvalPolicy,
        sandbox: settings.sandboxPolicy,
      });
    return { ok: true };
  });
  // Allow base64 expansion of 20 MiB of images plus message text and JSON.
  app.post('/api/sessions/action', { bodyLimit: 30 * 1024 * 1024 }, async (r) => {
    const b = z
      .object({
        host: z.string(),
        threadId: z.string(),
        action: z.enum(['rename', 'fork', 'archive', 'unarchive', 'interrupt', 'send', 'steer']),
        text: z.string().max(200000).optional(),
        images: attachmentsSchema,
        pdf: z.object({ name: z.string().max(255), data: z.string().max(27962028) }).optional(),
        videos: z.array(z.string().uuid()).max(1).optional(),
        turnId: z.string().optional(),
        beforeTurnId: z.string().min(1).optional(),
        model: z.string().optional(),
        effort: z
          .enum(['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'])
          .optional(),
      })
      .parse(r.body);
    const c = connection(b.host);
    if (['send', 'steer', 'interrupt', 'archive'].includes(b.action))
      recovery.cancel(b.host, b.threadId);
    switch (b.action) {
      case 'rename':
        return c.request('renameSession', { threadId: b.threadId, name: b.text || 'Untitled' });
      case 'fork': {
        const out = await forkThread(c, b.threadId, b.beforeTurnId);
        rememberAttached(b.host, out.thread.id);
        return out;
      }
      case 'archive': {
        const result = await c.request('archiveSession', { threadId: b.threadId });
        const state = removeExplorePin(store, b.host + ':' + b.threadId);
        if (state) broadcast({ type: 'explore-state', state });
        return {
          ...(result as object),
          workspaces: archiveWorkspaceConversation(store, b.host + ':' + b.threadId),
        };
      }
      case 'unarchive': {
        const result = await c.request('restoreSession', { threadId: b.threadId });
        const state = removeExplorePin(store, b.host + ':' + b.threadId, false);
        if (state) broadcast({ type: 'explore-state', state });
        return result;
      }
      case 'interrupt':
        if (!b.turnId) throw new Error('Active turn unavailable');
        return c.request('interrupt', { threadId: b.threadId, turnId: b.turnId });
      case 'send':
      case 'steer':
        let text = b.text;
        if (b.pdf) {
          const { path } = await remote(c.host, c.host.roots[0], {
            op: 'attachPdf',
            data: b.pdf.data,
          });
          text = [text, 'Attached PDF ' + JSON.stringify(b.pdf.name) + ' on this VM: ' + path]
            .filter(Boolean)
            .join('\n\n');
        }
        const video = await videoInput(b.videos, b.host, b.threadId);
        const input = [
          ...(text?.trim() || b.images?.length || !video.length
            ? messageInput(text, b.images)
            : []),
          ...video,
        ];
        if (b.action === 'steer') {
          if (!b.turnId) throw new Error('Active turn unavailable');
          try {
            return await c.request('steer', {
              threadId: b.threadId,
              input,
              expectedTurnId: b.turnId,
            });
          } catch (error) {
            // Only this explicit rejection proves the daemon did not accept the input.
            // Never resubmit after a disconnect, timeout or different active turn.
            if (!(error instanceof NoActiveTurn)) throw error;
          }
        }
        return c.request('send', {
          threadId: b.threadId,
          input,
          ...(b.model ? { model: b.model } : {}),
          ...(b.effort ? { effort: b.effort } : {}),
        });
    }
  });
  app.post('/api/requests/respond', async (r) => {
    const b = z
      .object({
        host: z.string(),
        id: z.string(),
        epoch: z.number(),
        decision: z.enum(['accept', 'decline', 'cancel']).optional(),
        answers: z.record(z.string(), z.array(z.string())).optional(),
      })
      .parse(r.body);
    connection(b.host).respond(b);
    return { ok: true };
  });
  const project = (id: string) => {
    const p = projects().find((x) => x.id === id);
    if (!p) throw new Error('Unknown project');
    return p;
  };
  app.post('/api/files', async (r) => {
    const b = z
      .object({
        project: z.string(),
        op: z.enum(['list', 'read', 'write', 'search']),
        path: z.string().max(4000).default('.'),
        data: z.string().max(6000000).optional(),
        revision: z.string().nullable().optional(),
        term: z.string().max(200).optional(),
      })
      .parse(r.body);
    const p = project(b.project);
    return remote(connection(p.host).host, p.path, b);
  });
  app.post('/api/repository', async (r, reply) => {
    reply.header('Cache-Control', 'no-store');
    const b = z
      .object({
        project: z.string(),
        branch: z.string().max(1024).optional(),
        version: z.number().int().nonnegative().optional(),
        action: z.enum([
          'overview',
          'tree',
          'file',
          'history',
          'blame',
          'commit',
          'changes',
          'patch',
          'review',
        ]),
        view: z.enum(['committed', 'staged', 'working']).default('committed'),
        rev: z
          .string()
          .regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/)
          .optional(),
        path: z.string().max(4096).default(''),
        offset: z.number().int().min(0).max(1000000).default(0),
        group: z.enum(['staged', 'unstaged', 'untracked', 'commit']).optional(),
      })
      .strict()
      .parse(r.body);
    if (b.action === 'patch' && (!b.group || !b.path)) throw Error('Choose a changed file');
    const p = project(b.project);
    return remote(connection(p.host).host, p.path, { ...b, op: 'repository' });
  });
  app.post('/api/git', async (r) => {
    const b = z
      .object({
        project: z.string(),
        action: z.enum([
          'status',
          'diff',
          'branches',
          'stage',
          'unstage',
          'commit',
          'checkout',
          'branch',
          'fetch',
          'pull',
          'push',
        ]),
        value: z.string().max(4000).optional(),
        path: z.string().max(4000).optional(),
        staged: z.boolean().optional(),
      })
      .parse(r.body);
    const p = project(b.project);
    return remote(connection(p.host).host, p.path, { ...b, op: 'git' });
  });
  app.get('/api/events', { websocket: true }, (ws, r) => {
    clients.add(ws);
    ws.send(JSON.stringify({ v: 1, type: 'hosts', hosts: hostViews() }));
    ws.send(JSON.stringify({ v: 1, type: 'requests', requests: pending() }));
    const check = setInterval(() => {
      if (!sessionValid(r)) ws.close(1008, 'Session expired');
      else ws.ping();
    }, 15000);
    ws.on('close', () => {
      clearInterval(check);
      clients.delete(ws);
    });
  });
  app.get('/api/terminal', { websocket: true }, (ws, r) => {
    try {
      const { project: id } = z.object({ project: z.string() }).parse(r.query);
      const p = project(id);
      terminals.attach(p.id, connection(p.host).host, p.path, ws);
      const check = setInterval(() => {
        if (!sessionValid(r)) ws.close(1008, 'Session expired');
      }, 15000);
      ws.on('close', () => clearInterval(check));
    } catch {
      ws.close(1008, 'Unknown project');
    }
  });
  app.addHook('onClose', async () => {
    closed = true;
    clearInterval(refresh);
    if (recoveryTimer) clearInterval(recoveryTimer);
    recovery.close();
    discovery.close();
    terminals.close();
    for (const c of connections.values()) c.close();
    for (const ws of clients) ws.close();
  });
  return { connections, catalogue, refreshHosts };
}
