import { codexUpdate } from '../codex-updates.js';
import { CodexConnection, type Host } from '../rpc.js';
import { compressionHistory } from '../compression.js';
import { itemTimingHistory } from '../item-timing.js';
import { permissionSettings, type PermissionMode } from '../../src/lib/permissions.js';
import {
  HistoryNotStarted,
  NoActiveTurn,
  type Answer,
  type Events,
  type HarnessAdapter,
  type HarnessConnection,
  type Operation,
} from './types.js';

const methods = {
  listSessions: 'thread/list',
  searchSessions: 'thread/search',
  readSession: 'thread/read',
  createSession: 'thread/start',
  resumeSession: 'thread/resume',
  forkSession: 'thread/fork',
  renameSession: 'thread/name/set',
  updateSettings: 'thread/settings/update',
  archiveSession: 'thread/archive',
  restoreSession: 'thread/unarchive',
  listTurns: 'thread/turns/list',
  listItems: 'thread/items/list',
  send: 'turn/start',
  steer: 'turn/steer',
  interrupt: 'turn/interrupt',
  listModels: 'model/list',
  loadedSessions: 'thread/loaded/list',
  usage: 'account/rateLimits/read',
  resetUsage: 'account/rateLimitResetCredit/consume',
  readGoal: 'thread/goal/get',
  setGoal: 'thread/goal/set',
  clearGoal: 'thread/goal/clear',
  enqueue: 'thread/queue/add',
  listQueue: 'thread/queue/list',
  startQueued: 'thread/queue/start',
  deleteQueued: 'thread/queue/delete',
} satisfies Record<Operation, string>;

class CodexAdapter implements HarnessConnection {
  private readonly transport: CodexConnection;
  constructor(readonly host: Host) {
    this.transport = new CodexConnection(host);
  }
  get state() {
    return this.transport.state;
  }
  get epoch() {
    return this.transport.epoch;
  }
  get requests() {
    return this.transport.requests;
  }
  connect() {
    return this.transport.connect();
  }
  close() {
    this.transport.close();
  }
  on<K extends keyof Events>(event: K, listener: (...args: Events[K]) => void) {
    this.transport.on(event, listener);
  }
  async request(operation: Operation, params?: unknown) {
    if (!Object.hasOwn(methods, operation)) throw new Error('Unsupported Codex operation');
    if (operation === 'createSession') {
      const { permissionMode, ...rest } = params as {
        permissionMode: PermissionMode;
        cwd: string;
        model?: string;
      };
      const sandbox = {
        full: 'danger-full-access',
        workspace: 'workspace-write',
        'read-only': 'read-only',
      }[permissionMode];
      if (!sandbox) throw new Error('Missing permission mode');
      params = {
        ...rest,
        approvalPolicy: permissionSettings(permissionMode).approvalPolicy,
        sandbox,
      };
    }
    if (
      this.host.agentAccess === 'workspace' &&
      ['createSession', 'updateSettings', 'forkSession', 'resumeSession', 'send'].includes(
        operation,
      )
    ) {
      const policy = params as
        | {
            sandbox?: string;
            sandboxPolicy?: { type: string; networkAccess?: boolean };
            permissions?: string;
          }
        | undefined;
      if (
        policy?.sandbox === 'danger-full-access' ||
        policy?.sandboxPolicy?.type === 'dangerFullAccess' ||
        policy?.sandboxPolicy?.type === 'externalSandbox' ||
        policy?.sandboxPolicy?.networkAccess ||
        (policy?.permissions && ![':workspace', ':read-only'].includes(policy.permissions))
      )
        throw new Error('Full permissions require operator opt-in on this machine');
    }
    try {
      return await this.transport.request(methods[operation], params);
    } catch (error) {
      if (error instanceof Error) {
        if (operation === 'steer' && error.message === 'no active turn to steer')
          throw new NoActiveTurn(error.message);
        if (
          operation === 'resumeSession' &&
          error.message ===
            'no rollout found for thread id ' + (params as { threadId: string }).threadId
        )
          throw new HistoryNotStarted(error.message);
      }
      throw error;
    }
  }
  async enrichHistory(threadId: string, page: any, includeCompression: boolean) {
    if (includeCompression) page = await compressionHistory(this.host, threadId, page);
    return itemTimingHistory(this.host, threadId, page);
  }
  respond(b: Answer) {
    const q = this.requests.get(b.id);
    if (!q) throw new Error('Request already resolved');
    let response: unknown;
    switch (q.method) {
      case 'item/tool/requestUserInput':
        if (!b.answers) throw new Error('Answers required');
        response = {
          answers: Object.fromEntries(
            Object.entries(b.answers).map(([k, answers]) => [k, { answers }]),
          ),
        };
        break;
      case 'item/commandExecution/requestApproval':
      case 'item/fileChange/requestApproval':
        if (!b.decision) throw new Error('Decision required');
        response = { decision: b.decision };
        break;
      case 'execCommandApproval':
      case 'applyPatchApproval':
        response = {
          decision:
            b.decision === 'accept' ? 'approved' : b.decision === 'cancel' ? 'abort' : 'denied',
        };
        break;
      case 'item/permissions/requestApproval':
        if (b.decision === 'accept')
          throw new Error(
            'Grant these permissions from the phone; this request type is not yet supported here',
          );
        response = { permissions: {}, scope: 'turn' };
        break;
      case 'mcpServer/elicitation/request':
        if (b.decision === 'accept')
          throw new Error('Complete this integration request from the phone');
        response = { action: 'decline', content: null };
        break;
      default:
        throw new Error('Respond to this request from the existing Codex client');
    }
    this.transport.respond(b.id, response, b.epoch);
  }
}

export const codex: HarnessAdapter = {
  id: 'codex',
  update: codexUpdate,
  operations: Object.keys(methods) as Operation[],
  create: (host) => new CodexAdapter(host),
};
