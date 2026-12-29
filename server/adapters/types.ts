import type { Host, RpcMessage } from '../rpc.js';

// The workspace owns operation names. Existing clients consume the v1 thread,
// turn and event shapes. Adapters translate to those shapes at this boundary.
export type Operation =
  | 'listSessions'
  | 'searchSessions'
  | 'readSession'
  | 'createSession'
  | 'resumeSession'
  | 'forkSession'
  | 'renameSession'
  | 'updateSettings'
  | 'archiveSession'
  | 'restoreSession'
  | 'listTurns'
  | 'listItems'
  | 'send'
  | 'steer'
  | 'interrupt'
  | 'listModels'
  | 'loadedSessions'
  | 'usage'
  | 'resetUsage'
  | 'readGoal'
  | 'setGoal'
  | 'clearGoal'
  | 'enqueue'
  | 'listQueue'
  | 'startQueued'
  | 'deleteQueued';

export type Answer = {
  id: string;
  epoch: number;
  decision?: 'accept' | 'decline' | 'cancel';
  answers?: Record<string, string[]>;
};
export type Events = {
  state: ['offline' | 'connecting' | 'online'];
  ready: [unknown];
  event: [RpcMessage];
  request: [RpcMessage];
  resolved: [string];
};
export interface Operations {
  request(operation: Operation, params?: unknown): Promise<any>;
}
export interface HarnessConnection extends Operations {
  readonly host: Host;
  readonly state: Events['state'][0];
  readonly epoch: number;
  readonly requests: ReadonlyMap<string, RpcMessage>;
  connect(): Promise<void>;
  close(): void;
  on<K extends keyof Events>(event: K, listener: (...args: Events[K]) => void): void;
  respond(answer: Answer): void;
  enrichHistory(threadId: string, page: any, includeCompression: boolean): Promise<any>;
}
export type AgentUpdate = (
  c: HarnessConnection,
  params: { action: 'check' | 'install' | 'restart'; target?: string; current?: string },
) => Promise<unknown>;
export interface HarnessAdapter {
  readonly update?: AgentUpdate;
  readonly id: string;
  readonly operations: readonly Operation[];
  create(host: Host): HarnessConnection;
}

// Only explicit rejections allow the workspace's recovery paths.
export class NoActiveTurn extends Error {}
export class HistoryNotStarted extends Error {}
