import type { Thread } from '../../server/protocol-0.154/v2/Thread';
import type { Turn as ProtocolTurn } from '../../server/protocol-0.154/v2/Turn';
export type { Thread };
export type ItemTiming = { startedAtMs?: number; completedAtMs?: number };
export type Turn = ProtocolTurn & {
  itemTimings?: Record<string, ItemTiming>;
  activity?: { kind: 'compacting'; checkedAt: number } | null;
};
export type HostView = {
  id: string;
  harness?: string;
  guestProfile?: 'personal' | 'dedicated';
  agentAccess?: 'workspace' | 'allow-full';
  operations?: string[];
  name: string;
  target: string;
  vmid?: number;
  instance?: string;
  roots: string[];
  state: string;
  epoch: number;
};
export type Project = {
  id: string;
  host: string;
  name: string;
  path: string;
  previews: string[];
  repository?: { commonDir: string; root: string };
  locations?: { id: string; name: string; path: string; previews: string[] }[];
};
export type Session = Pick<
  Thread,
  'id' | 'name' | 'cwd' | 'createdAt' | 'updatedAt' | 'canAcceptDirectInput' | 'preview' | 'status'
> & {
  host: string;
  parentThreadId?: string | null;
  agentNickname?: string | null;
  agentRole?: string | null;
  forkedFromId?: string | null;
};
export type Pending = {
  host: string;
  epoch: number;
  id: number | string;
  method: string;
  params: Record<string, any>;
};
export type Service = {
  name: string;
  status: string;
  url?: string;
  vmid?: number;
  tags?: string[];
  artworkType?: string;
  notes?: string;
};

export const coreWidgets = ['Project Tools', 'Preview', 'Files', 'Git', 'Terminal'] as const;
// Retain saved plugin tabs even when their implementation is absent.
export type PluginWidgetKind = `plugin:${string}`;
export type ToolWidget = {
  id: string;
  kind: (typeof coreWidgets)[number] | PluginWidgetKind;
  projectId: string;
};
