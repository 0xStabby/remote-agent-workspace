import { acpUpdate } from './acp-updates.js';
import { acpModels } from './acp-models.js';
import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';
import { posix } from 'node:path';
import { z } from 'zod';
import type { Host, RpcMessage } from '../rpc.js';
import type { Answer, Events, HarnessAdapter, HarnessConnection, Operation } from './types.js';
import { AcpTransport, launch } from './acp-transport.js';

type Kind = 'claude' | 'hermes';
const operations: Operation[] = [
  'listModels',
  'listSessions',
  'searchSessions',
  'createSession',
  'resumeSession',
  'readSession',
  'listTurns',
  'listItems',
  'send',
  'interrupt',
];
const now = () => Math.floor(Date.now() / 1000);
const identifier = z
  .string()
  .min(1)
  .max(256)
  .regex(/^[a-zA-Z0-9_-]+$/);
function turn(id: string) {
  return {
    id,
    status: 'inProgress',
    startedAt: now(),
    completedAt: null as number | null,
    durationMs: null as number | null,
    error: null as null | { message: string },
    itemsView: 'full',
    items: [] as any[],
  };
}
type Turn = ReturnType<typeof turn>;
type Session = {
  id: string;
  cwd: string;
  name: string;
  updatedAt: number;
  turns: Turn[];
  active?: Turn;
  loading?: Promise<void>;
  loaded?: boolean;
  manual?: boolean;
  cancelled?: boolean;
  models?: ReturnType<typeof acpModels>;
  switching?: boolean;
};
type Approval = { id: string | number; session: Session; allow: string; deny?: string };
function page<T>(items: T[], params: any) {
  const offset = params.cursor == null ? 0 : Number(params.cursor);
  if (!Number.isSafeInteger(offset) || offset < 0) throw Error('Invalid cursor');
  const data = items.slice(offset, offset + (params.limit ?? 60)),
    end = offset + data.length;
  return { data, nextCursor: end < items.length ? String(end) : null, backwardsCursor: null };
}
function detail(s: Session, kind: Kind) {
  return {
    id: s.id,
    name: s.name,
    preview: s.name,
    cwd: s.cwd,
    createdAt: s.updatedAt,
    updatedAt: s.updatedAt,
    modelProvider: kind,
    status: s.active ? { type: 'active', activeFlags: [] } : { type: 'idle' },
    turns: [],
  };
}
function allowed(host: Host, path: string) {
  return (
    typeof path === 'string' &&
    posix.isAbsolute(path) &&
    host.roots.some((root) => {
      const rel = posix.relative(root, path);
      return rel !== '..' && !rel.startsWith('../') && !posix.isAbsolute(rel);
    })
  );
}
export class AcpConnection extends EventEmitter<Events> implements HarnessConnection {
  state: Events['state'][0] = 'offline';
  epoch = 0;
  readonly requests = new Map<string, RpcMessage>();
  private approvals = new Map<string, Approval>();
  private sessions = new Map<string, Session>();
  private wire?: AcpTransport;
  private opening?: Promise<void>;
  private timer?: NodeJS.Timeout;
  private stopped = false;
  private attempts = 0;
  private images = false;
  private running?: string;
  async update(params: Parameters<import('./types.js').AgentUpdate>[1]) {
    const epoch = this.epoch;
    const info = await acpUpdate(this.host, this.kind, params);
    if (epoch !== this.epoch || !this.wire || this.state !== 'online')
      throw Error('Agent reconnected. Check the version again.');
    if (params.action === 'restart') {
      if (this.running !== params.current || info.installed !== params.target)
        throw Error('Agent changed. Check again.');
      if (
        this.requests.size ||
        [...this.sessions.values()].some((s) => s.active || s.switching || s.loading)
      )
        throw Error('Finish all work before reconnecting.');
      this.wire.close();
      await this.connect();
      return { restarted: true };
    }
    if (params.action === 'install') this.running = params.current;
    return { ...info, running: this.running };
  }
  constructor(
    readonly host: Host,
    private kind: Kind,
    private spawnAgent = launch,
  ) {
    super();
  }
  connect() {
    if (this.stopped) return Promise.reject(Error('Agent closed'));
    if (this.opening) return this.opening;
    if (this.state === 'online') return Promise.resolve();
    clearTimeout(this.timer);
    this.opening = this.open().finally(() => {
      this.opening = undefined;
    });
    return this.opening;
  }
  private async open() {
    this.state = 'connecting';
    this.emit('state', this.state);
    const wire = new AcpTransport(
      this.spawnAgent(this.host),
      (m) => this.receive(m),
      () => this.disconnect(wire),
    );
    this.wire = wire;
    try {
      const info = await wire.call('initialize', {
        protocolVersion: 1,
        clientCapabilities: {},
        clientInfo: { name: 'raw', version: '1' },
      });
      if (
        info?.protocolVersion !== 1 ||
        !info.agentCapabilities?.loadSession ||
        !info.agentCapabilities?.sessionCapabilities?.list ||
        this.wire !== wire
      )
        throw Error('Agent lacks ACP session support');
      this.images = info.agentCapabilities.promptCapabilities?.image === true;
      this.epoch++;
      this.attempts = 0;
      this.state = 'online';
      this.emit('state', this.state);
      this.emit('ready', info);
    } catch (error) {
      wire.close();
      throw error;
    }
  }
  private disconnect(wire: AcpTransport) {
    if (this.wire !== wire) return;
    this.wire = undefined;
    this.running = undefined;
    for (const key of this.approvals.keys()) this.clear(key);
    this.sessions.clear();
    this.state = 'offline';
    this.emit('state', this.state);
    if (!this.stopped)
      this.timer = setTimeout(
        () => void this.connect().catch(() => {}),
        Math.min(60000, 2000 * 2 ** this.attempts++),
      ).unref();
  }
  close() {
    this.stopped = true;
    clearTimeout(this.timer);
    this.wire?.close();
  }
  private clear(key: string) {
    this.approvals.delete(key);
    this.requests.delete(key);
    this.emit('resolved', key);
  }
  respond(answer: Answer) {
    const a = this.approvals.get(answer.id);
    if (!a || !this.wire || answer.epoch !== this.epoch || !a.session.active)
      throw Error('Expired agent approval');
    const optionId =
      answer.decision === 'accept' ? a.allow : answer.decision === 'decline' ? a.deny : undefined;
    this.wire.reply(a.id, {
      outcome: optionId ? { outcome: 'selected', optionId } : { outcome: 'cancelled' },
    });
    this.clear(answer.id);
  }
  private event(s: Session, method: string, params: any) {
    this.emit('event', { method, params: { threadId: s.id, ...params } });
  }
  private receive({ method, params: p, id }: Pick<RpcMessage, 'method' | 'params' | 'id'>) {
    const s = this.sessions.get(String(p?.sessionId));
    if (id !== undefined) {
      if (method !== 'session/request_permission') {
        this.wire?.reply(id);
        return;
      }
      const options = z
        .array(z.object({ kind: z.string(), optionId: z.string().min(1) }))
        .safeParse(p?.options);
      const choices = options.success ? options.data : [];
      const allow = choices.find((o) => o.kind === 'allow_once')?.optionId;
      if (
        !s?.active ||
        s.cancelled ||
        !s.manual ||
        !allow ||
        new Set(choices.map((o) => o.optionId)).size !== choices.length
      ) {
        this.wire?.reply(id, { outcome: { outcome: 'cancelled' } });
        return;
      }
      const key = randomUUID(),
        call = p?.toolCall as any;
      const req = {
        id: key,
        method: 'item/commandExecution/requestApproval',
        params: {
          threadId: s.id,
          turnId: s.active.id,
          cwd: s.cwd,
          reason: String(call?.title ?? 'Agent permission request'),
          command: JSON.stringify(call?.rawInput ?? call?.content ?? {}),
          toolCall: call,
        },
      };
      this.approvals.set(key, {
        id,
        session: s,
        allow,
        deny: choices.find((o) => o.kind === 'reject_once')?.optionId,
      });
      this.requests.set(key, req);
      this.emit('request', req);
      return;
    }
    if (method !== 'session/update' || !s) return;
    const u = p?.update as any;
    if (u?.sessionUpdate === 'config_option_update') {
      s.models = acpModels(u);
      this.event(s, 'raw/modelsChanged', { model: s.models?.current });
      return;
    }
    if (u?.sessionUpdate === 'current_mode_update') {
      s.manual = u.currentModeId === 'default';
      if (!s.manual && s.active) this.cancel(s);
      return;
    }
    if (u?.sessionUpdate === 'session_info_update' && typeof u.title === 'string') s.name = u.title;
    const user = u?.sessionUpdate === 'user_message_chunk';
    if (!user && u?.sessionUpdate !== 'agent_message_chunk') return;
    if (u.content?.type !== 'text' || typeof u.content.text !== 'string') return;
    if (s.loaded && (!s.active || user)) return;
    let t = s.active ?? s.turns.at(-1);
    if (!t || (!s.active && user && t.items.at(-1)?.type !== 'userMessage')) {
      t = turn('history-' + s.turns.length);
      t.status = 'completed';
      t.startedAt = s.updatedAt;
      t.completedAt = s.updatedAt;
      s.turns.push(t);
    }
    const type = user ? 'userMessage' : 'agentMessage';
    let item = t.items.at(-1);
    if (item?.type !== type) {
      const id = t.id + '-' + t.items.length;
      item = user ? { id, type, content: [{ type: 'text', text: '' }] } : { id, type, text: '' };
      t.items.push(item);
    }
    if (user) item.content[0].text += u.content.text;
    else item.text += u.content.text;
    if (s.active)
      this.event(s, 'item/agentMessage/delta', {
        turnId: t.id,
        itemId: item.id,
        delta: u.content.text,
      });
  }
  private async refresh(wire: AcpTransport) {
    const seen = new Set<string>();
    let cursor: string | undefined;
    do {
      const result = await wire.call('session/list', { cursor });
      if (this.wire !== wire) throw Error('Agent changed');
      for (const entry of result.sessions) {
        if (!identifier.safeParse(entry.sessionId).success || !allowed(this.host, entry.cwd))
          continue;
        const id = entry.sessionId;
        if (!this.sessions.has(id))
          this.sessions.set(id, {
            id,
            cwd: entry.cwd,
            name: entry.title || '',
            updatedAt: Math.floor(Date.parse(entry.updatedAt) / 1000) || now(),
            turns: [],
          });
      }
      cursor = result.nextCursor;
      if (cursor && (seen.has(cursor) || seen.size >= 200))
        throw Error('Agent listing did not terminate');
      if (cursor) seen.add(cursor);
    } while (cursor);
  }
  private async configure(wire: AcpTransport, s: Session, result: any) {
    if (!result?.modes?.availableModes?.some((m: any) => m.id === 'default'))
      throw Error('Agent manual approval mode unavailable');
    await wire.call('session/set_mode', { sessionId: s.id, modeId: 'default' });
    if (this.wire !== wire) throw Error('Agent changed');
    s.models = acpModels(result) ?? s.models;
    s.manual = true;
    s.loaded = true;
  }
  private async load(wire: AcpTransport, s: Session) {
    if (s.loaded) return;
    if (!s.loading) {
      s.turns = [];
      s.loading = wire
        .call('session/load', { cwd: s.cwd, sessionId: s.id, mcpServers: [] })
        .then((r) => this.configure(wire, s, r))
        .finally(() => {
          s.loading = undefined;
        });
    }
    await s.loading;
  }
  private cancel(s: Session) {
    s.cancelled = true;
    for (const [key, a] of this.approvals)
      if (a.session === s) this.respond({ id: key, epoch: this.epoch, decision: 'cancel' });
    this.wire?.notify('session/cancel', { sessionId: s.id });
  }
  private finish(s: Session, t: Turn, status: string) {
    if (this.sessions.get(s.id) !== s || s.active !== t) return;
    for (const [key, a] of this.approvals)
      if (a.session === s) this.respond({ id: key, epoch: this.epoch, decision: 'cancel' });
    t.status = status;
    t.completedAt = now();
    t.durationMs = 1000 * (t.completedAt - t.startedAt);
    if (status === 'failed')
      t.error = {
        message: 'Agent prompt failed. Check sign-in and the remote session before retrying.',
      };
    s.active = undefined;
    s.updatedAt = now();
    this.event(s, 'turn/completed', { turn: t });
  }
  async request(op: Operation, p: any = {}): Promise<any> {
    const wire = this.wire;
    if (!wire || this.state !== 'online') throw Error('Agent offline');
    if (!operations.includes(op)) throw Error('Unsupported agent operation');
    if (op === 'listSessions' || op === 'searchSessions') {
      if (p.archived) return page([], p);
      if (!p.cursor) await this.refresh(wire);
      const rows = [...this.sessions.values()]
        .filter(
          (s) =>
            (!p.cwd || [p.cwd].flat().includes(s.cwd)) &&
            (!p.searchTerm || s.name.toLowerCase().includes(p.searchTerm.toLowerCase())),
        )
        .sort((a, b) => b.updatedAt - a.updatedAt)
        .map((s) => detail(s, this.kind));
      return page<unknown>(op === 'searchSessions' ? rows.map((thread) => ({ thread })) : rows, p);
    }
    if (op === 'createSession') {
      if (!allowed(this.host, p.cwd) || p.permissionMode !== 'manual' || p.model)
        throw Error('Use the configured agent default model and manual approval mode');
      const result = await wire.call('session/new', { cwd: p.cwd, mcpServers: [] });
      const id = identifier.parse(result.sessionId);
      if (this.sessions.has(id) || this.wire !== wire) throw Error('Unexpected session identity');
      const s: Session = { id, name: '', cwd: p.cwd, updatedAt: now(), turns: [] };
      await this.configure(wire, s, result);
      this.sessions.set(id, s);
      return { thread: detail(s, this.kind), modelProvider: this.kind, model: s.models?.current };
    }
    if (!this.sessions.has(p.threadId)) await this.refresh(wire);
    const s = this.sessions.get(p.threadId);
    if (!s) throw Error('Unknown agent session');
    if (op === 'readSession') return { thread: detail(s, this.kind) };
    await this.load(wire, s);
    if (this.wire !== wire) throw Error('Agent changed');
    if (op === 'resumeSession')
      return { thread: detail(s, this.kind), modelProvider: this.kind, model: s.models?.current };
    if (op === 'listModels')
      return {
        data: s.models?.list.map((m) => ({ ...m, isDefault: m.model === s.models?.current })) || [],
        nextCursor: null,
      };
    if (op === 'listTurns')
      return page(
        [...s.turns].reverse().map((t) => ({ ...t, items: [] })),
        p,
      );
    if (op === 'listItems') {
      const t = s.turns.find((t) => t.id === p.turnId);
      if (!t) throw Error('Unknown turn');
      const items = t.items.map((item) => ({ turnId: t.id, item }));
      return page(p.sortDirection === 'asc' ? items : items.reverse(), p);
    }
    if (op === 'interrupt') {
      if (!s.active || s.active.id !== p.turnId) throw Error('Active turn changed');
      this.cancel(s);
      return {};
    }
    if (op !== 'send' || s.active || !s.manual || s.switching || p.effort)
      throw Error('Agent unavailable or unsupported settings');
    const prompt = p.input.map((item: any) => {
      if (item.type === 'text' && typeof item.text === 'string')
        return { type: 'text', text: item.text };
      const match =
        this.images &&
        item.type === 'image' &&
        /^data:(image\/[a-z0-9+-]+);base64,([a-zA-Z0-9+/=]+)$/.exec(item.url);
      if (match) return { type: 'image', mimeType: match[1], data: match[2] };
      throw Error('Unsupported agent input');
    });
    if (p.model && p.model !== s.models?.current) {
      const catalog = s.models;
      if (!catalog?.list.some((m) => m.model === p.model))
        throw Error('Model unavailable for this session');
      s.switching = true;
      try {
        if (catalog.configId) {
          const result = await wire.call('session/set_config_option', {
            sessionId: s.id,
            configId: catalog.configId,
            value: p.model,
          });
          s.models = acpModels(result);
          if (s.models?.current !== p.model) throw Error('Model selection was not confirmed');
        } else {
          await wire.call('session/set_model', { sessionId: s.id, modelId: p.model });
          catalog.current = p.model;
        }
        if (this.wire !== wire || !s.manual || s.active) throw Error('Agent changed');
      } finally {
        s.switching = false;
      }
    }
    const t = turn(randomUUID());
    s.active = t;
    s.cancelled = false;
    s.turns.push(t);
    t.items.push({ type: 'userMessage', id: t.id + '-0', content: p.input });
    s.name ||= prompt.find((i: any) => i.type === 'text')?.text.slice(0, 100) || 'New conversation';
    s.updatedAt = now();
    this.event(s, 'turn/started', { turn: structuredClone(t) });
    void wire.call('session/prompt', { sessionId: s.id, prompt }).then(
      (r) => this.finish(s, t, r?.stopReason === 'cancelled' ? 'interrupted' : 'completed'),
      () => this.finish(s, t, 'failed'),
    );
    return { turn: structuredClone(t) };
  }
  async enrichHistory(_threadId: string, result: any) {
    return result;
  }
}
export function acp(kind: Kind): HarnessAdapter {
  return {
    id: kind,
    operations,
    update: (c, p) => (c as AcpConnection).update(p),
    create: (host) => new AcpConnection(host, kind),
  };
}
