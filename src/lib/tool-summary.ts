import type { Turn } from './types';
type Item = Turn['items'][number];
export function toolSummary(items: Item[]) {
  let commands = 0,
    reads = 0,
    lists = 0,
    searches = 0,
    files = 0,
    tools = 0;
  for (const item of items) {
    if (item.type === 'commandExecution') {
      const actions = item.commandActions || [];
      if (!actions.length || actions.some((a) => a.type === 'unknown')) commands++;
      for (const a of actions) {
        if (a.type === 'read') reads++;
        if (a.type === 'listFiles') lists++;
        if (a.type === 'search') searches++;
      }
    } else if (item.type === 'fileChange') files += item.changes.length;
    else tools++;
  }
  const parts: string[] = [];
  if (reads) parts.push(`Read ${reads} ${reads === 1 ? 'file' : 'files'}`);
  if (lists) parts.push(`Listed ${lists} ${lists === 1 ? 'directory' : 'directories'}`);
  if (searches) parts.push(`Searched ${searches} ${searches === 1 ? 'time' : 'times'}`);
  if (commands) parts.push(`Ran ${commands} ${commands === 1 ? 'command' : 'commands'}`);
  if (files) parts.push(`Changed ${files} ${files === 1 ? 'file' : 'files'}`);
  if (tools) parts.push(`Used ${tools} ${tools === 1 ? 'tool' : 'tools'}`);
  return parts.join(' · ') || 'Tool activity';
}
export function toolItemLabel(item: any): string {
  if (item.type === 'commandExecution') {
    const actions = item.commandActions || [];
    if (actions.length && actions.every((a: any) => a.type === 'read'))
      return 'Read ' + actions.map((a: any) => a.name || a.path).join(', ');
    if (actions.length && actions.every((a: any) => a.type === 'listFiles'))
      return 'Listed files' + (actions[0].path ? ' in ' + actions[0].path : '');
    return 'Ran ' + item.command;
  }
  if (item.type === 'mcpToolCall') return item.server + ' · ' + item.tool;
  if (item.type === 'dynamicToolCall' || item.type === 'collabAgentToolCall')
    return String(item.tool);
  if (item.type === 'webSearch') return 'Web search';
  return item.name || item.type;
}
