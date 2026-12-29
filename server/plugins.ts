import type { FastifyInstance } from 'fastify';
import type { HarnessConnection } from './adapters/types.js';
import type { Project } from '../src/lib/types.js';
import { installed } from '../plugins/server.js';

type Context = {
  dataDir: string;
  projectViews: () => Project[];
  connection: (id: string) => HarnessConnection;
};
export type Register = (app: FastifyInstance, context: Context) => void;

export function registerPlugins(
  app: FastifyInstance,
  requested: string[] | undefined,
  context: Context,
) {
  const ids = requested ?? installed.map((p) => p.id);
  for (const id of ids)
    if (!installed.some((p) => p.id === id)) throw new Error('Unknown workspace plugin: ' + id);
  const enabled = installed.filter((p) => ids.includes(p.id));
  for (const plugin of enabled) plugin.register(app, context);
  return enabled.map((p) => p.id);
}

/** Trusted build-time integrations, independent of runtime plugin selection. */
export interface ServerSite {
  aliases?: Record<string, readonly string[]>;
  clientName?: string;
  prepareThread?: (
    host: string,
    params: unknown,
    readThread: (id: string) => Promise<{ modelProvider?: string; reasoningEffort?: string }>,
  ) => Promise<unknown>;
  previews?: (
    catalogue: import('./catalogue.js').Catalogue,
    file?: string,
  ) => import('./link-previews.js').PreviewProvider | undefined;
}
