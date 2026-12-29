import { exploreMock } from './explore-mock';
import type { Route } from '@playwright/test';
// Existing UI fixtures share the same server preference contract across reloads.
const states = new WeakMap<object, { revision: number; catalog: unknown }>();
export async function workspaceMock(route: Route) {
  if (await exploreMock(route)) return true;
  if (new URL(route.request().url()).pathname !== '/api/workspaces') return false;
  const page = route.request().frame().page();
  let state = states.get(page) || { revision: 0, catalog: null };
  const body = route.request().postDataJSON();
  if (body) {
    if (body.revision !== state.revision) {
      await route.fulfill({ status: 409, json: { error: 'Workspace changed' } });
      return true;
    }
    state = { revision: state.revision + 1, catalog: body.catalog };
    states.set(page, state);
  }
  await route.fulfill({ json: state });
  return true;
}
