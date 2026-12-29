import React, { useState } from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { short, useRead, type Scope, type Commit } from './shared';
type Change = { path: string; status: string };
type Group = 'staged' | 'unstaged' | 'untracked' | 'commit';
type Changes = Record<Exclude<Group, 'commit'>, Change[]>;
const names = {
  staged: 'Staged',
  unstaged: 'Unstaged',
  untracked: 'Untracked',
  commit: 'Changed files',
};
function splitDiff(lines: string[]) {
  const pairs: [string, string][] = [];
  let removed: string[] = [],
    added: string[] = [];
  function flush() {
    for (let i = 0; i < Math.max(removed.length, added.length); i++)
      pairs.push([removed[i] || '', added[i] || '']);
    removed = [];
    added = [];
  }
  let hunk = false;
  for (const line of lines) {
    if (line.startsWith('@@')) hunk = true;
    if (hunk && line.startsWith('-')) removed.push(line);
    else if (hunk && line.startsWith('+')) added.push(line);
    else {
      flush();
      pairs.push([line, line]);
    }
  }
  flush();
  return pairs;
}
function tone(line: string) {
  return line.startsWith('+')
    ? 'plus'
    : line.startsWith('-')
      ? 'minus'
      : line.startsWith('@@')
        ? 'hunk'
        : '';
}
function Patch({
  scope,
  path,
  group,
  split,
}: {
  scope: Scope;
  path: string;
  group: Group;
  split: boolean;
}) {
  const { data, error } = useRead<{ diff: string }>(scope, 'patch', { path, group });
  if (!data) return <p role="status">{error || 'Reading changes…'}</p>;
  if (!data.diff) return <p>No diff available. Refresh to check the current state.</p>;
  const lines = data.diff.split('\n');
  if (lines.length > 15000) return <p>Diff exceeds 15,000 lines. Inspect this file locally.</p>;
  return (
    <pre className={'repoDiff' + (split ? ' split' : '')}>
      {split
        ? splitDiff(lines).map(([left, right], i) => (
            <span key={i}>
              <code className={tone(left)}>{left}</code>
              <code className={tone(right)}>{right}</code>
            </span>
          ))
        : lines.map((line, i) => (
            <code className={tone(line)} key={i}>
              {line}
            </code>
          ))}
    </pre>
  );
}
export function ChangesView({
  scope,
  commit,
  open,
}: {
  scope: Scope;
  commit?: Commit;
  open: (id: string) => void;
}) {
  const { data, error } = useRead<Changes & { files: Change[]; message: string }>(
    scope,
    commit ? 'commit' : 'changes',
    commit ? { rev: commit.id, view: 'committed' } : {},
  );
  const [split, set] = useState(false);
  const [selected, select] = useState('');
  if (!data) return <p role="status">{error || 'Loading changes…'}</p>;
  const groups: Group[] = commit ? ['commit'] : ['staged', 'unstaged', 'untracked'];
  return (
    <>
      {commit ? (
        <section className="repoBox">
          <div className="repoBar">
            <strong>
              {short(commit.id)} · {commit.author}
            </strong>
            <button onClick={() => open(commit.id)}>Browse files</button>
          </div>
          <p className="repoMessage">{data.message}</p>
        </section>
      ) : (
        <p>Local checkout · Index against HEAD, working files against the index</p>
      )}
      <div className="repoBar">
        <span>Diff view</span>
        {['Unified', 'Side by side'].map((label, i) => (
          <button key={label} aria-pressed={split === !!i} onClick={() => set(!!i)}>
            {label}
          </button>
        ))}
      </div>
      {groups.map((group) => {
        const rows = (group === 'commit' ? data.files : data[group]) || [];
        return (
          <section className="repoBox" key={group}>
            <div className="repoBar">
              <strong>
                {names[group]} · {rows.length}
              </strong>
            </div>
            {!rows.length && <p>No files</p>}
            {rows.map((r) => {
              const id = group + ':' + r.path;
              return (
                <React.Fragment key={id}>
                  <button
                    className="repoRow"
                    aria-expanded={selected === id}
                    onClick={() => select(selected === id ? '' : id)}
                  >
                    {selected === id ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
                    <b>{r.status}</b>
                    {r.path}
                  </button>
                  {selected === id && (
                    <Patch
                      scope={commit ? { ...scope, view: 'committed', rev: commit.id } : scope}
                      group={group}
                      path={r.path}
                      split={split}
                    />
                  )}
                </React.Fragment>
              );
            })}
          </section>
        );
      })}
    </>
  );
}
