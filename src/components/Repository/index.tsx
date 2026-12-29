import React, { useCallback, useMemo, useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  ChevronRight,
  File,
  Folder,
  GitBranch,
  GitCommitHorizontal,
  RefreshCw,
  X,
  BookOpen,
  History,
  FileDiff,
  ShieldCheck,
} from 'lucide-react';
import { createPortal } from 'react-dom';
import { ChangesView } from './Changes';
import { FileView, Blame } from './File';
import {
  bytes,
  short,
  useRead,
  type Commit,
  type Location,
  type Go,
  type Scope,
  type View,
  type Overview,
} from './shared';
import type { Project } from '../../lib/types';
import './style.css';

type Entry = { name: string; folder: boolean; size: number; subject?: string; commit?: string };
function Tree({
  scope,
  path,
  go,
  open,
}: {
  scope: Scope;
  path: string;
  go: Go;
  open: (id: string) => void;
}) {
  const { data, error } = useRead<{ entries: Entry[]; total: number; readme?: string }>(
    scope,
    'tree',
    { path },
  );
  const [filter, set] = useState('');
  const [max, more] = useState(150);
  if (!data) return <p role="status">{error || 'Reading files…'}</p>;
  const rows = data.entries.filter((e) => e.name.toLowerCase().includes(filter.toLowerCase()));
  return (
    <>
      <section className="repoBox">
        <div className="repoBar">
          <strong>{data.total.toLocaleString()} files in repository</strong>
          <input
            aria-label="Filter this directory"
            placeholder="Filter directory"
            value={filter}
            onChange={(e) => set(e.target.value)}
          />
        </div>
        {path && (
          <button
            className="repoRow"
            onClick={() => go({ page: 'Code', path: path.split('/').slice(0, -1).join('/') })}
          >
            <Folder size={16} />
            ..
          </button>
        )}
        {rows.slice(0, max).map((e) => (
          <div className="repoEntry" key={e.name}>
            <button
              title={e.name}
              onClick={() =>
                go({ page: 'Code', path: (path ? path + '/' : '') + e.name, file: !e.folder })
              }
            >
              {e.folder ? <Folder size={16} className="repoFolder" /> : <File size={16} />}
              <span>{e.name}</span>
            </button>
            {e.commit ? (
              <button className="repoSubject" title={e.subject} onClick={() => open(e.commit!)}>
                <span>{e.subject}</span>
              </button>
            ) : (
              <span />
            )}
            <small>{e.folder ? '' : bytes(e.size)}</small>
          </div>
        ))}
        {!rows.length && <p>No matching files</p>}
        {max < rows.length && <button onClick={() => more(max + 150)}>Show more</button>}
      </section>
      {data.readme && <FileView inline scope={scope} path={data.readme} go={go} />}
    </>
  );
}
function HistoryList({ scope, loc, go }: { scope: Scope; loc: Location; go: Go }) {
  const { data, error } = useRead<{ commits: Commit[]; more: boolean }>(scope, 'history', {
    path: loc.path,
    offset: loc.offset,
  });
  if (!data) return <p role="status">{error || 'Reading history…'}</p>;
  return (
    <section className="repoBox">
      <div className="repoBar">
        <strong>{loc.path || 'Commit history'}</strong>
      </div>
      {data.commits.map((c) => (
        <button key={c.id} className="repoRow" onClick={() => go({ ...loc, commit: c })}>
          <GitCommitHorizontal size={17} />
          <span>
            <strong>{c.subject || '(empty message)'}</strong>
            <small>
              {c.author} · {new Date(c.date).toLocaleString()} · {short(c.id)}
            </small>
          </span>
        </button>
      ))}
      {!data.commits.length && <p>No commits yet</p>}
      {data.more && (
        <button onClick={() => go({ ...loc, offset: (loc.offset || 0) + 30 })}>
          Older commits
        </button>
      )}
    </section>
  );
}
type Finding = { where: string; kind: string; path: string; line?: number; revision?: string };
function Review({ scope, go }: { scope: Scope; go: Go }) {
  const { data, error } = useRead<{
    issues: Finding[];
    scanned: number;
    commits: number;
    skipped: number;
    capped: boolean;
  }>(scope, 'review');
  const [filter, set] = useState('');
  if (!data)
    return <p role="status">{error || 'Checking files, README links and reachable history…'}</p>;
  const hits = data.issues.filter((i) =>
    [i.kind, i.where, i.path].join(' ').toLowerCase().includes(filter.toLowerCase()),
  );
  return (
    <>
      <div className="repoStats">
        {[
          [data.issues.length + (data.capped ? '+' : ''), 'Findings'],
          [data.commits, 'Commits'],
          [data.scanned, 'Checked'],
          [data.skipped, 'Skipped'],
        ].map(([n, label]) => (
          <div key={label}>
            <b>{n}</b>
            <small>{label}</small>
          </div>
        ))}
      </div>
      <p>
        Checks the selected snapshot and its reachable Git history for credentials, personal
        details, internal addresses and generated files. Also checks the root license, README and
        local README links.
      </p>
      <p>
        Heuristic review only. Examples may match. Binary contents are excluded. Text scan limits
        are 1 MiB per file, 64 MiB total and 15,000 objects. Review skipped files separately.
      </p>
      {data.capped && <p role="alert">Showing the first 300 findings.</p>}
      <section className="repoBox">
        <div className="repoBar">
          <strong>Inspect before sharing</strong>
          <input
            aria-label="Filter findings"
            placeholder="Filter findings"
            value={filter}
            onChange={(e) => set(e.target.value)}
          />
        </div>
        {!hits.length && <p>No matching findings</p>}
        {hits.map((i, n) => (
          <button
            key={n}
            className="repoRow"
            disabled={!i.path || i.where !== 'Snapshot'}
            onClick={() => go({ page: 'Code', path: i.path, line: i.line, file: true })}
          >
            <span>
              <strong>{i.kind}</strong>
              <small>
                {i.where} · {i.path || 'Root'}
                {i.line ? ' · line ' + i.line : ''}
              </small>
            </span>
          </button>
        ))}
      </section>
    </>
  );
}
const tabs = { Code: BookOpen, Commits: History, Changes: FileDiff, Review: ShieldCheck };
const views = { committed: 'Committed', staged: 'Staged', working: 'Working tree' };
export function Repository({ project }: { project: Project }) {
  const [view, setView] = useState<View>('committed');
  const [selected, setSelected] = useState<{ rev?: string; name?: string }>({});
  const [stack, setStack] = useState<Location[]>([{ page: 'Code' }]);
  const [version, refresh] = useState(0);
  const loc = stack[stack.length - 1];
  const path = loc.path || '';
  const panel = useRef<HTMLDivElement>(null);
  const go = useCallback<Go>((target) => setStack((s) => [...s, target]), []);
  function reset(page: Location['page'] = 'Code') {
    setStack([{ page }]);
  }
  function open(rev?: string, name?: string) {
    setView('committed');
    setSelected({ rev, name });
    reset();
  }
  const { data, error } = useRead<Overview>(
    { project: project.id, view, rev: selected.name ? undefined : selected.rev },
    'overview',
    { version, branch: selected.name },
  );
  const scope = useMemo(
    () => ({ project: project.id, view, rev: data?.rev || undefined }),
    [project.id, view, data?.rev],
  );
  useEffect(() => {
    if (panel.current) panel.current.scrollTop = 0;
  }, [loc, version]);
  const parts = path ? path.split('/') : [];
  return (
    <div className="repo" ref={panel}>
      <div className="repoNav">
        {(Object.keys(tabs) as Location['page'][]).map((page) => {
          const Icon = tabs[page];
          return (
            <button key={page} aria-pressed={loc.page === page} onClick={() => reset(page)}>
              <Icon size={15} />
              {page}
            </button>
          );
        })}
      </div>
      <div className="repoBar">
        {stack.length > 1 && (
          <button
            title="Go back"
            aria-label="Repository back"
            onClick={() => setStack((s) => s.slice(0, -1))}
          >
            <ArrowLeft size={16} />
          </button>
        )}
        {loc.page !== 'Changes' && (
          <>
            <select
              aria-label="Repository snapshot"
              value={view}
              onChange={(e) => {
                setView(e.target.value as View);
                setSelected({});
                reset(loc.page);
              }}
            >
              {Object.entries(views).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
            {view === 'committed' && data?.branches && (
              <label className="repoBranch">
                <GitBranch size={14} />
                <select
                  aria-label="Branch or revision"
                  value={selected.name || selected.rev || ''}
                  onChange={(e) => {
                    const branch = data.branches.find((b) => b.name === e.target.value);
                    open(branch?.id, branch?.name);
                  }}
                >
                  <option value="">{data.branch || 'HEAD'} (HEAD)</option>
                  {selected.rev && !selected.name && (
                    <option value={selected.rev}>{short(selected.rev)}</option>
                  )}
                  {data.branches.map((b) => (
                    <option key={b.name} value={b.name}>
                      {b.name}
                    </option>
                  ))}
                </select>
              </label>
            )}
          </>
        )}
        <button
          className="repoRefresh"
          title="Refresh repository"
          aria-label="Refresh repository"
          onClick={() => {
            refresh((v) => v + 1);
          }}
        >
          <RefreshCw size={15} />
        </button>
      </div>
      {!data?.latest ? (
        <p role="status">{error || 'Opening repository…'}</p>
      ) : (
        <div key={JSON.stringify([scope, loc, version])}>
          {loc.page !== 'Changes' && (
            <div className="repoMeta">
              {view === 'staged'
                ? 'Index · Includes staged changes only'
                : view === 'working'
                  ? 'Local files · Includes untracked files, excludes ignored files'
                  : data.rev
                    ? 'Snapshot ' + short(data.rev)
                    : 'No commits yet'}{' '}
              · {data.count} commits
            </div>
          )}
          {loc.page === 'Code' && (
            <>
              <div className="repoCrumbs">
                <button onClick={() => reset()}>{project.name}</button>
                {parts.map((part, i) => (
                  <React.Fragment key={i}>
                    <ChevronRight size={13} />
                    {i === parts.length - 1 ? (
                      <strong>{part}</strong>
                    ) : (
                      <button
                        onClick={() => go({ page: 'Code', path: parts.slice(0, i + 1).join('/') })}
                      >
                        {part}
                      </button>
                    )}
                  </React.Fragment>
                ))}
              </div>
              {loc.blame ? (
                <Blame scope={scope} path={path} open={open} />
              ) : loc.file ? (
                <FileView path={path} go={go} scope={scope} anchor={loc.anchor} line={loc.line} />
              ) : (
                <>
                  {!path &&
                    data.latest.map((c) => (
                      <button
                        className="repoRow repoHead"
                        key={c.id}
                        onClick={() => go({ page: 'Commits', commit: c })}
                      >
                        <GitCommitHorizontal size={18} />
                        <span>
                          <strong>{c.subject}</strong>
                          <small>
                            {c.author} · {new Date(c.date).toLocaleDateString()} · {short(c.id)}
                          </small>
                        </span>
                      </button>
                    ))}
                  <Tree scope={scope} path={path} go={go} open={open} />
                </>
              )}
            </>
          )}
          {loc.page === 'Commits' && !loc.commit && <HistoryList scope={scope} loc={loc} go={go} />}
          {(loc.page === 'Changes' || loc.commit) && (
            <ChangesView scope={scope} commit={loc.commit} open={open} />
          )}
          {loc.page === 'Review' && <Review scope={scope} go={go} />}
        </div>
      )}
    </div>
  );
}
export function RepositoryDialog({ project, close }: { project: Project; close: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current!;
    d.showModal();
    return () => d.close();
  }, []);
  return createPortal(
    <dialog className="repoDialog" aria-label="Repository" ref={ref} onCancel={close}>
      <header>
        <GitBranch size={18} />
        <strong>{project.name}</strong>
        <button onClick={close} aria-label="Close repository">
          <X size={18} />
        </button>
      </header>
      <Repository project={project} />
    </dialog>,
    document.body,
  );
}
