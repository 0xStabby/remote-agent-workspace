import type { ComponentType } from 'react';
import type { LucideIcon } from 'lucide-react';
import type { Project, Session, ToolWidget } from './types';

type Context = { projects: Project[]; projectId?: string; current?: Session };
export interface ClientPlugin {
  id: string;
  actions: {
    label: string;
    icon: LucideIcon;
    title?: string;
    run: (openWidget: (kind: ToolWidget['kind']) => void) => void;
  }[];
  Overlay?: ComponentType<Context>;
  widget?: { kind: ToolWidget['kind']; query: string; component: ComponentType<Context> };
}

export interface ClientSite {
  Support?: typeof import('../components/TechSupport').TechSupport;
  modelInfo?: (
    host: string,
    provider: string,
    model: string,
  ) =>
    | {
        efforts?: string[];
        providerLabel?: string;
        description?: string;
      }
    | undefined;
}
