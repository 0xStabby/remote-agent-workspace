import { describe, it, expect } from 'vitest';
import { parseFileDiff } from '../src/lib/file-diff';
describe('file patches', () => {
  it('numbers multiple hunks and distinguishes headers from changed header-like content', () => {
    const rows = parseFileDiff(
      '--- a/a\n+++ b/a\n@@ -8,2 +8,2 @@\n context\n--- old\n+++ new\n@@ -30,0 +31,1 @@\n+last\n\\ No newline at end of file\n',
      'update',
    );
    expect(rows[0].kind).toBe('meta');
    expect(rows[1].kind).toBe('meta');
    expect(rows[3]).toEqual({ kind: 'context', text: 'context', oldLine: 8, newLine: 8 });
    expect(rows[4]).toEqual({ kind: 'removed', text: '-- old', oldLine: 9 });
    expect(rows[5]).toEqual({ kind: 'added', text: '++ new', newLine: 9 });
    expect(rows[7]).toEqual({ kind: 'added', text: 'last', newLine: 31 });
    expect(rows[8].kind).toBe('meta');
  });
  it('preserves raw new/deleted file content including leading signs and blank lines', () => {
    expect(parseFileDiff('+value\n\n', 'add')).toEqual([
      { kind: 'added', text: '+value', newLine: 1 },
      { kind: 'added', text: '', newLine: 2 },
    ]);
    expect(parseFileDiff('old\n', 'delete')).toEqual([
      { kind: 'removed', text: 'old', oldLine: 1 },
    ]);
    expect(parseFileDiff('', 'update')).toEqual([]);
  });
  it('does not invent line numbers for unnumbered patches or binary output', () => {
    expect(parseFileDiff('@@ function\n-old\n+new\n', 'update')[2]).toEqual({
      kind: 'added',
      text: 'new',
      newLine: undefined,
    });
    expect(parseFileDiff('Binary files differ', 'update')[0]).toEqual({
      kind: 'meta',
      text: 'Binary files differ',
    });
  });
});
