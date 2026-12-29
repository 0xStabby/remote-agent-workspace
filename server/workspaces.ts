import { coreWidgets } from '../src/lib/types.js';
import { z } from 'zod';
import { consolidateWorkspaces } from './workspace-migration.js';
import type { FastifyInstance } from 'fastify';
import type { Store } from './store.js';
const id = z.string().min(1).max(200),
  name = z.string().trim().min(1).max(80);
const session = z.object({
  id,
  host: id,
  forkedFromId: id.nullable().optional(),
  name: z.string().nullable().optional(),
  cwd: z.string().max(4000),
  createdAt: z.number(),
  updatedAt: z.number(),
  canAcceptDirectInput: z.boolean().nullable().optional(),
});
// Conversation counts are bounded by the request/geometry byte limits, not a tab cap.
const node: z.ZodType<any> = z.lazy(() =>
  z.union([
    z.object({
      type: z.literal('tab'),
      id,
      component: z.enum(['conversation', 'container', 'tool']),
    }),
    z.object({
      type: z.enum(['row', 'tabset']),
      id: z.string().optional(),
      weight: z.number().positive().optional(),
      selected: z.number().int().optional(),
      active: z.boolean().optional(),
      children: z.array(node),
    }),
  ]),
);
const geometry = z
  .string()
  .max(200000)
  .nullable()
  .transform((value, ctx) => {
    if (value === null) return null;
    try {
      const raw = JSON.parse(value);
      const parsed = z
        .object({ version: z.literal(1), model: z.object({ layout: node }) })
        .parse(raw);
      if (parsed.model.layout.type !== 'row') throw Error();
      return JSON.stringify(parsed);
    } catch {
      ctx.addIssue({ code: 'custom', message: 'Invalid layout geometry' });
      return z.NEVER;
    }
  });
const widget = z.object({
  id,
  kind: z.union([
    z.enum(coreWidgets),
    z
      .string()
      .max(100)
      .regex(/^plugin:[a-z][a-z0-9-]*$/),
  ]),
  projectId: id,
});
const toolLayout = z.object({
  widgets: z.array(widget).max(100),
  geometry,
  members: z.array(id).optional(),
  name: name.optional(),
});
const layout = z.object({
  id,
  name,
  sessions: z.array(session),
  widgets: z.array(widget).max(100).optional(),
  active: z.string().max(400),
  geometry,
  conversationTools: z.record(z.string().max(400), toolLayout).optional(),
});
export const workspaceCatalog = z
  .object({
    structureVersion: z.literal(2).optional(),
    geometry: geometry.optional(),
    selectedWorkspace: id,
    selectedLayout: id,
    workspaces: z
      .array(
        z.object({
          id,
          name,
          geometry: geometry.optional(),
          layouts: z.array(layout).min(1).max(30),
        }),
      )
      .min(1)
      .max(30),
  })
  .superRefine((c, ctx) => {
    const ids = new Set<string>();
    for (const w of c.workspaces) {
      if (c.structureVersion === 2 && w.layouts.length !== 1)
        ctx.addIssue({
          code: 'custom',
          message: 'Refresh this page: conversation tabs now belong directly to their workspace',
        });
      for (const item of [w, ...w.layouts]) {
        if (ids.has(item.id)) ctx.addIssue({ code: 'custom', message: 'Duplicate ID' });
        ids.add(item.id);
      }
      for (const l of w.layouts) {
        const keys = l.sessions.map((s) => s.host + ':' + s.id);
        const grouped = new Set<string>();
        for (const [key, tools] of Object.entries(l.conversationTools || {})) {
          for (const member of tools.members || []) {
            if (
              member === key ||
              !keys.includes(member) ||
              grouped.has(member) ||
              l.conversationTools?.[member]
            )
              ctx.addIssue({ code: 'custom', message: 'Invalid conversation group' });
            grouped.add(member);
          }
          if (
            !keys.includes(key) ||
            new Set(tools.widgets.map((w) => w.id)).size !== tools.widgets.length ||
            tools.widgets.some((w) => [key, ...(tools.members || [])].includes(w.id))
          )
            ctx.addIssue({ code: 'custom', message: 'Invalid conversation tools' });
        }
        const widgetIds = (l.widgets || []).map((w) => w.id);
        if (new Set([...keys, ...widgetIds]).size !== keys.length + widgetIds.length)
          ctx.addIssue({ code: 'custom', message: 'Duplicate widget ID' });
        if (new Set(keys).size !== keys.length || (l.active && !keys.includes(l.active)))
          ctx.addIssue({ code: 'custom', message: 'Invalid conversation selection' });
      }
    }
    if (
      !c.workspaces
        .find((w) => w.id === c.selectedWorkspace)
        ?.layouts.some((l) => l.id === c.selectedLayout)
    )
      ctx.addIssue({ code: 'custom', message: 'Invalid layout selection' });
  });
// The daemon archive event is shared by every browser. Persist its layout
// cleanup once here, then deliver that same revision to all clients.
export function archiveWorkspaceConversation(store: Store, key: string) {
  const snapshot = store.get<{ revision: number; catalog: z.infer<typeof workspaceCatalog> }>(
    'workspace-catalog',
  );
  if (!snapshot?.catalog) return snapshot;
  let touched = false;
  for (const w of snapshot.catalog.workspaces)
    for (const l of w.layouts) {
      if (!l.sessions.some((s) => s.host + ':' + s.id === key)) continue;
      touched = true;
      l.sessions = l.sessions.filter((s) => s.host + ':' + s.id !== key);
      const keys = new Set(l.sessions.map((s) => s.host + ':' + s.id));
      const next: NonNullable<typeof l.conversationTools> = {};
      for (const [owner, t] of Object.entries(l.conversationTools || {})) {
        const members = [owner, ...(t.members || [])].filter((id) => keys.has(id));
        if (members.length) next[members[0]] = { ...t, members: members.slice(1) };
      }
      const geometry = (
        saved: string | null,
        allowed: Set<string>,
        rename: Record<string, string> = {},
      ) => {
        const raw = saved
          ? JSON.parse(saved)
          : { version: 1, model: { layout: { type: 'row', children: [] } } };
        const prune = (n: any): any => {
          if (n.type === 'tab') {
            const id = rename[n.id] || n.id;
            return allowed.has(id) ? { ...n, id } : null;
          }
          const children = (n.children || []).map(prune).filter(Boolean);
          return {
            ...n,
            selected: Math.min(Math.max(n.selected || 0, 0), Math.max(0, children.length - 1)),
            children,
          };
        };
        raw.model.layout = prune(raw.model.layout);
        return JSON.stringify(raw);
      };
      const renamed: Record<string, string> = {};
      for (const [owner, t] of Object.entries(l.conversationTools || {}))
        if (owner === key && t.members?.length) renamed[owner] = t.members[0];
      const grouped = new Set(Object.values(next).flatMap((t) => t.members || []));
      l.geometry = geometry(
        l.geometry,
        new Set(
          [...keys].filter((id) => !grouped.has(id)).concat((l.widgets || []).map((w) => w.id)),
        ),
        renamed,
      );
      for (const [owner, t] of Object.entries(next))
        t.geometry = geometry(
          t.geometry,
          new Set([owner, ...(t.members || []), ...t.widgets.map((w) => w.id)]),
        );
      l.conversationTools = next;
      if (l.active === key)
        l.active = l.sessions[0] ? l.sessions[0].host + ':' + l.sessions[0].id : '';
    }
  if (touched) {
    snapshot.revision++;
    store.set('workspace-catalog', snapshot);
  }
  return snapshot;
}
export function workspaceSettingsRoutes(app: FastifyInstance, store: Store) {
  const existing = store.get<any>('workspace-catalog');
  if (existing?.catalog && existing.catalog.structureVersion !== 2) {
    store.set('workspace-catalog-before-conversation-tools-v2', existing);
    store.set('workspace-catalog', {
      revision: existing.revision + 1,
      catalog: workspaceCatalog.parse(consolidateWorkspaces(existing.catalog)),
    });
  }
  app.get('/api/workspaces', async (_r, reply) =>
    reply
      .header('Cache-Control', 'no-store')
      .send(store.get('workspace-catalog') || { revision: 0, catalog: null }),
  );
  app.post('/api/workspaces', { bodyLimit: 2 * 1024 * 1024 }, async (r, reply) => {
    const b = z
      .object({ revision: z.number().int().nonnegative(), catalog: workspaceCatalog })
      .parse(r.body);
    const current = store.get('workspace-catalog') || { revision: 0, catalog: null };
    if (current.catalog?.structureVersion === 2 && b.catalog.structureVersion !== 2)
      return reply
        .code(409)
        .send({ error: 'Workspace structure was updated. Refresh this page to continue.' });
    if (current.revision !== b.revision)
      return reply.code(409).send({
        error: 'Workspaces changed in another window. Load the saved version before editing again.',
      });
    const saved = { revision: current.revision + 1, catalog: b.catalog };
    store.set('workspace-catalog', saved);
    return saved;
  });
}
