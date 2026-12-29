import type { Turn, Pending } from './types';
export const progressSummary = (item: any): string =>
  (item?.summary || [])
    .filter((s: unknown) => typeof s === 'string' && s.trim())
    .join('\n')
    .trim();
const short = (text: string) => text.replace(/\s+/g, ' ').trim().slice(0, 220);
export function replyActivity(
  turn: Turn | undefined,
  requests: Pending[],
  flags: string[] = [],
  agent = 'Codex',
) {
  if (requests.length || flags.length) {
    const question =
      flags.includes('waitingOnUserInput') ||
      requests.some((r) => r.method === 'item/tool/requestUserInput');
    return {
      title: question ? 'Waiting for your answer' : 'Waiting for approval',
      detail: 'Your response is needed to continue.',
      waiting: true,
    };
  }
  if (
    turn?.status === 'inProgress' &&
    !turn.items.length &&
    turn.activity?.kind === 'compacting' &&
    Date.now() - turn.activity.checkedAt < 15000
  )
    return {
      title: 'Compressing conversation history',
      detail: `${agent} is making room for your next reply. This can take a minute or more.`,
    };
  const item = turn?.items.at(-1);
  if (!item)
    return { title: 'Preparing reply', detail: `Waiting for the first update from ${agent}.` };
  if (item.type === 'reasoning')
    return {
      title: 'Preparing reply',
      detail: short(progressSummary(item)) || `${agent} has not provided a progress summary yet.`,
    };
  if (item.type === 'commandExecution' && item.status === 'inProgress')
    return { title: 'Running command', detail: short(item.command) };
  if (item.type === 'fileChange' && item.status === 'inProgress')
    return { title: 'Editing files', detail: short(item.changes.map((c) => c.path).join(', ')) };
  if (item.type === 'mcpToolCall' && item.status === 'inProgress')
    return { title: 'Using a tool', detail: item.server + ' · ' + item.tool };
  if (item.type === 'dynamicToolCall' && item.status === 'inProgress')
    return { title: 'Using a tool', detail: item.tool };
  if (item.type === 'collabAgentToolCall' && item.status === 'inProgress')
    return { title: 'Working with another agent', detail: String(item.tool) };
  if (item.type === 'agentMessage')
    return {
      title: item.phase === 'commentary' ? 'Working' : 'Writing reply',
      detail: short(item.text) || 'Waiting for reply text.',
    };
  return { title: 'Working', detail: `Waiting for the next update from ${agent}.` };
}
