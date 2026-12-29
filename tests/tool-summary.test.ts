import { test, expect } from 'vitest';
import { toolSummary, toolItemLabel } from '../src/lib/tool-summary';
test('summarizes structured actions without guessing what arbitrary shell text does', () => {
  const read: any = {
    type: 'commandExecution',
    command: 'cat a.ts',
    commandActions: [{ type: 'read', name: 'a.ts', path: 'a.ts' }],
  };
  const command: any = {
    type: 'commandExecution',
    command: 'cat maybe-a-file',
    commandActions: [],
  };
  expect(toolSummary([read, command])).toBe('Read 1 file · Ran 1 command');
  expect(toolItemLabel(read)).toBe('Read a.ts');
  expect(
    toolSummary([
      {
        type: 'commandExecution',
        commandActions: [
          { type: 'listFiles', path: 'src' },
          { type: 'search', query: 'test' },
        ],
      } as any,
    ]),
  ).toBe('Listed 1 directory · Searched 1 time');
});
