export type DiffLine = {
  kind: 'added' | 'removed' | 'context' | 'meta';
  text: string;
  oldLine?: number;
  newLine?: number;
};
export function parseFileDiff(diff: string, kind: string): DiffLine[] {
  const lines = diff.split('\n');
  if (lines.at(-1) === '') lines.pop();
  const rawFile =
    (kind === 'add' || kind === 'delete') &&
    !lines.some((line) => /^@@|^diff --git |^--- |^\+\+\+ /.test(line));
  let oldLine: number | undefined,
    newLine: number | undefined,
    inHunk = false;
  return lines.map((text) => {
    if (rawFile)
      return kind === 'add'
        ? { kind: 'added', text, newLine: (newLine = (newLine ?? 0) + 1) }
        : { kind: 'removed', text, oldLine: (oldLine = (oldLine ?? 0) + 1) };
    const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(text);
    if (hunk) {
      oldLine = Number(hunk[1]);
      newLine = Number(hunk[2]);
      inHunk = true;
      return { kind: 'meta', text };
    }
    if (text.startsWith('@@')) {
      oldLine = newLine = undefined;
      inHunk = true;
      return { kind: 'meta', text };
    }
    if (text.startsWith('diff --git ')) {
      inHunk = false;
      oldLine = newLine = undefined;
    }
    if (
      text.startsWith('\\') ||
      (!inHunk &&
        /^(--- |\+\+\+ |diff |index |new file |deleted file |rename |similarity )/.test(text))
    )
      return { kind: 'meta', text };
    const nextOld = () => (oldLine === undefined ? undefined : oldLine++),
      nextNew = () => (newLine === undefined ? undefined : newLine++);
    if (text.startsWith('+')) return { kind: 'added', text: text.slice(1), newLine: nextNew() };
    if (text.startsWith('-')) return { kind: 'removed', text: text.slice(1), oldLine: nextOld() };
    if (text.startsWith(' '))
      return { kind: 'context', text: text.slice(1), oldLine: nextOld(), newLine: nextNew() };
    return { kind: 'meta', text };
  });
}
