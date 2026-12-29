import { Repository } from './Repository';
import { Select } from './Select';
import React, { useCallback, useState, useEffect } from 'react';
import { api, encode, decode } from '../lib/api';
import type { Project, Service, ToolWidget } from '../lib/types';
import { Editor } from './Editor';
import { Terminal } from './Terminal';
export function ProjectTools({
  project,
  onSaved,
  tool,
}: {
  project: Project;
  onSaved: () => void;
  tool?: ToolWidget['kind'];
}) {
  const [tab, setTab] = useState<string>(tool && tool !== 'Project Tools' ? tool : 'Preview'),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false),
    [services, setServices] = useState<Service[]>([]),
    [stale, setStale] = useState(false);
  const [dir, setDir] = useState('.'),
    [entries, setEntries] = useState<any[]>([]),
    [file, setFile] = useState(''),
    [text, setText] = useState(''),
    [base, setBase] = useState(''),
    [revision, setRevision] = useState<string | null>(null),
    [image, setImage] = useState(''),
    [search, setSearch] = useState(''),
    [matches, setMatches] = useState<any[]>([]);
  const [operations, showOperations] = useState(false);
  const [repoVersion, refreshRepo] = useState(0);
  const [git, setGit] = useState(''),
    [gitValue, setGitValue] = useState(''),
    [preview, setPreview] = useState(project.previews[0] || ''),
    [mobile, setMobile] = useState(false),
    [previewNonce, setPreviewNonce] = useState(0),
    [manage, setManage] = useState(false);
  async function run(fn: () => Promise<void>) {
    setBusy(true);
    setError('');
    try {
      await fn();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }
  const list = useCallback(
    async (path: string) => {
      const r = await api('files', { project: project.id, op: 'list', path });
      setEntries(r.entries);
      setDir(path);
    },
    [project.id],
  );
  useEffect(() => {
    void run(async () => {
      const r = await api('catalogue');
      setServices(r.entries);
      setStale(r.stale);
      await list('.');
    });
  }, [list]);
  async function open(path: string) {
    if (text !== base && !confirm('Discard unsaved edits?')) return;
    await run(async () => {
      const r = await api('files', { project: project.id, op: 'read', path });
      setFile(path);
      setRevision(r.revision);
      if (/\.(png|jpg|jpeg|gif|webp)$/i.test(path)) {
        setImage(`data:image/${path.split('.').at(-1)?.replace('jpg', 'jpeg')};base64,${r.data}`);
        setText('');
        setBase('');
      } else {
        setImage('');
        const t = decode(r.data);
        setText(t);
        setBase(t);
      }
    });
  }
  async function gitAction(action: string, staged = false) {
    await run(async () => {
      const r = await api('git', { project: project.id, action, value: gitValue, staged });
      setGit(r.output);
      if (!['status', 'diff', 'branches'].includes(action)) refreshRepo((v) => v + 1);
      if (r.code !== 0) throw new Error('Git exited ' + r.code + '; review the output');
    });
  }
  const available = services.filter((s) => s.status === 'ready' && s.url?.startsWith('https://'));
  return (
    <section className="projectTools">
      {(!tool || tool === 'Project Tools') && (
        <div className="toolTabs">
          {['Preview', 'Files', 'Git', 'Terminal'].map((t) => (
            <button
              className={tab === t ? 'selected' : ''}
              key={t}
              onClick={() => {
                setTab(t);
              }}
            >
              {t}
            </button>
          ))}
        </div>
      )}
      <div className="projectCaption">
        {project.name}
        <code>{project.path}</code>
      </div>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {tab === 'Preview' && (
        <>
          <div className="toolbar">
            <Select
              aria-label="Preview site"
              value={preview}
              onChange={(e) => setPreview(e.target.value)}
            >
              <option value="">Choose a site</option>
              {project.previews.map((url) => (
                <option key={url}>{url}</option>
              ))}
            </Select>
            <button title="Refresh preview" onClick={() => setPreviewNonce((n) => n + 1)}>
              ↻
            </button>
            <button onClick={() => setMobile(!mobile)}>{mobile ? 'Desktop' : 'Mobile'}</button>
            <button onClick={() => setManage(!manage)}>Sites</button>
          </div>
          {manage && (
            <div className="sitePicker">
              <p>Link existing private sites to this project.</p>
              {stale && (
                <p className="error">Catalogue is stale. Showing the last available inventory.</p>
              )}
              {available.map((s) => (
                <label key={s.url} className="checkbox">
                  <input
                    type="checkbox"
                    checked={project.previews.includes(s.url!)}
                    onChange={(e) =>
                      void run(async () => {
                        await api('projects', {
                          ...project,
                          previews: e.target.checked
                            ? [...project.previews, s.url!]
                            : project.previews.filter((x) => x !== s.url),
                        });
                        onSaved();
                      })
                    }
                  />
                  <span>
                    {s.name}
                    <small>{s.url}</small>
                  </span>
                </label>
              ))}
              <button
                onClick={() =>
                  void run(async () => {
                    const r = await api('catalogue/refresh', {});
                    setServices(r.entries);
                    setStale(r.stale);
                  })
                }
              >
                Refresh catalogue
              </button>
            </div>
          )}
          {preview ? (
            <>
              <div className="previewLink">
                <a href={preview} target="_blank" rel="noreferrer">
                  Open in new tab ↗
                </a>
                <small>If this app blocks embedding or needs a separate login, use the link.</small>
              </div>
              <div className={'previewFrame ' + (mobile ? 'mobilePreview' : '')}>
                <iframe
                  key={preview + previewNonce}
                  title="Application preview"
                  src={preview}
                  referrerPolicy="no-referrer"
                  sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-downloads"
                />
              </div>
            </>
          ) : (
            <div className="empty">
              <h3>Your apps, already running.</h3>
              <p>Choose Sites to link an HTTPS website from the configured service catalogue.</p>
            </div>
          )}
        </>
      )}
      {tab === 'Files' && (
        <>
          <div className="toolbar">
            <button
              onClick={() => void run(() => list(dir.split('/').slice(0, -1).join('/') || '.'))}
            >
              ↑
            </button>
            <code>{dir}</code>
            <button onClick={() => void run(() => list(dir))}>Refresh</button>
            <label className="upload">
              Upload
              <input
                type="file"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f)
                    void run(async () => {
                      if (f.size > 4 * 1024 * 1024) throw new Error('File exceeds 4 MB');
                      const data = await new Promise<string>((resolve, reject) => {
                        const r = new FileReader();
                        r.onload = () => resolve(String(r.result).split(',')[1]);
                        r.onerror = reject;
                        r.readAsDataURL(f);
                      });
                      await api('files', {
                        project: project.id,
                        op: 'write',
                        path: dir + '/' + f.name,
                        data,
                        revision: null,
                      });
                      await list(dir);
                    });
                }}
              />
            </label>
          </div>
          <form
            className="toolbar"
            onSubmit={(e) => {
              e.preventDefault();
              void run(async () =>
                setMatches(
                  (await api('files', { project: project.id, op: 'search', term: search })).matches,
                ),
              );
            }}
          >
            <input
              placeholder="Search files and contents"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
            <button>Search</button>
          </form>
          {matches.length > 0 && (
            <div className="matches">
              {matches.map((m, i) => (
                <button key={i} onClick={() => void open(m.path)}>
                  {m.path}:{m.line}
                  <small>{m.text}</small>
                </button>
              ))}
              <button onClick={() => setMatches([])}>Clear results</button>
            </div>
          )}
          <div className="fileWorkspace">
            <div className="fileTree">
              {entries.map((e) => (
                <button
                  key={e.name}
                  onClick={() =>
                    e.directory
                      ? void run(() => list(dir + '/' + e.name))
                      : void open(dir + '/' + e.name)
                  }
                >
                  {e.directory ? '▸' : '·'} {e.name}
                  {e.symlink ? ' ↗' : ''}
                </button>
              ))}
            </div>
            <div className="fileContent">
              {file ? (
                <>
                  <div className="toolbar">
                    <code>
                      {file}
                      {text !== base ? ' *' : ''}
                    </code>
                    <button
                      disabled={busy || !!image || text === base}
                      onClick={() =>
                        void run(async () => {
                          const r = await api('files', {
                            project: project.id,
                            op: 'write',
                            path: file,
                            data: encode(text),
                            revision,
                          });
                          setRevision(r.revision);
                          setBase(text);
                        })
                      }
                    >
                      Save
                    </button>
                    <button
                      onClick={() =>
                        void run(async () => {
                          const r = await api('files', {
                            project: project.id,
                            op: 'read',
                            path: file,
                          });
                          const bytes = Uint8Array.from(atob(r.data), (x) => x.charCodeAt(0));
                          const url = URL.createObjectURL(new Blob([bytes]));
                          const a = document.createElement('a');
                          a.href = url;
                          a.download = file.split('/').at(-1) || 'download';
                          a.click();
                          setTimeout(() => URL.revokeObjectURL(url), 1000);
                        })
                      }
                    >
                      Download
                    </button>
                  </div>
                  {image ? (
                    <img src={image} alt={file} />
                  ) : (
                    <Editor value={text} onChange={setText} />
                  )}
                </>
              ) : (
                <div className="empty">Select a file to inspect or edit.</div>
              )}
            </div>
          </div>
        </>
      )}
      {tab === 'Git' && (
        <>
          <div className="toolbar wrap">
            <input
              aria-label="Git argument"
              placeholder="File, branch or commit message"
              value={gitValue}
              onChange={(e) => setGitValue(e.target.value)}
            />
            <button aria-expanded={operations} onClick={() => showOperations(!operations)}>
              Git actions
            </button>
          </div>
          {operations && (
            <div className="repoOperations">
              <div className="toolbar wrap">
                {['status', 'diff', 'branches', 'fetch', 'pull', 'push'].map((a) => (
                  <button disabled={busy} key={a} onClick={() => void gitAction(a)}>
                    {a}
                  </button>
                ))}
                <button disabled={busy} onClick={() => void gitAction('diff', true)}>
                  Staged diff
                </button>
              </div>
              <div className="toolbar wrap">
                {['stage', 'unstage', 'commit', 'checkout', 'branch'].map((a) => (
                  <button disabled={busy || !gitValue} key={a} onClick={() => void gitAction(a)}>
                    {a}
                  </button>
                ))}
              </div>
              <pre className="gitOutput">
                {git || 'Actions affect the local checkout, regardless of the snapshot below.'}
              </pre>
            </div>
          )}
          <Repository project={project} key={project.id + ':' + repoVersion} />
        </>
      )}
      {tab === 'Terminal' && <Terminal project={project.id} />}
    </section>
  );
}
