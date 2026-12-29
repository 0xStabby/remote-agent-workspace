import React, { useRef, useState } from 'react';
import { MessageCircle } from 'lucide-react';
import type { HostView, Project } from '../lib/types';
import type { useWorkspaces } from '../hooks/useWorkspaces';

type Props = {
  projects: Project[];
  hosts: HostView[];
  state: ReturnType<typeof useWorkspaces>;
  creating: boolean;
  onStart: (project: Project, layoutId: string) => Promise<void>;
};

const storageKey = 'raw.appChangesProject';
export function TechSupport({ projects, hosts, state, creating, onStart }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [workspace, setWorkspace] = useState('');
  const [selected, setSelected] = useState('');
  const workspaces = state.catalog?.workspaces ?? [];
  const target = workspaces.find((w) => w.id === workspace)?.layouts[0];
  const choices = projects.flatMap((p) =>
    p.locations?.length ? p.locations.map((l) => ({ ...p, ...l })) : [p],
  );
  const project = choices.find((p) => p.id === selected);
  const hostFor = (p: Project) => hosts.find((h) => h.id === p.host);
  const online = project && hostFor(project)?.state === 'online';

  function show() {
    const destination =
      workspaces.find((w) => w.id === workspace) ??
      workspaces.find((w) => /^support$/i.test(w.name)) ??
      state.workspace;
    setWorkspace(destination?.id ?? '');
    let saved = selected;
    try {
      saved = localStorage.getItem(storageKey) ?? saved;
    } catch {
      /* Storage is optional. */
    }
    const matches = choices.filter(
      (p) => p.path.replace(/\/+$/, '').split('/').pop() === 'remote-agent-workspace',
    );
    setSelected(
      saved
        ? (choices.find((p) => p.id === saved)?.id ?? '')
        : matches.length === 1
          ? matches[0].id
          : '',
    );
    dialog.current?.showModal();
  }
  function start() {
    if (!target || !project || !online || creating || state.error) return;
    try {
      localStorage.setItem(storageKey, project.id);
    } catch {
      /* Keep the in-memory choice. */
    }
    dialog.current?.close();
    void onStart(project, target.id);
  }
  return (
    <>
      <button
        className="nestedTabButton techSupport"
        title="Tech support"
        aria-label="Tech support"
        onClick={show}
      >
        <MessageCircle size={17} aria-hidden="true" />
      </button>
      <dialog ref={dialog} className="modal supportDialog" aria-label="Tech support">
        <header>
          <h2>Tech support</h2>
          <button onClick={() => dialog.current?.close()}>Close</button>
        </header>
        <h3>App changes</h3>
        {choices.length ? (
          <>
            <p>Start a new chat in the project that contains the RAW source code.</p>
            <label>
              RAW project
              <select value={project?.id ?? ''} onChange={(e) => setSelected(e.target.value)}>
                <option value="">Choose a project</option>
                {choices.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name} · {hostFor(p)?.name ?? p.host} · {p.path}
                  </option>
                ))}
              </select>
            </label>
            {project && <p className="supportPath">{project.path}</p>}
            <label>
              Support workspace
              <select value={workspace} onChange={(e) => setWorkspace(e.target.value)}>
                {workspaces.map((w) => (
                  <option key={w.id} value={w.id}>
                    {w.name}
                  </option>
                ))}
              </select>
            </label>
            {project && !online && <p role="status">Connect this machine to start a chat.</p>}
            {state.error && (
              <p role="alert">Resolve workspace saving before starting a support chat.</p>
            )}
            <button
              className="primary"
              disabled={creating || !target || !!state.error || !online}
              onClick={start}
            >
              New app changes chat
            </button>
          </>
        ) : (
          <p>
            Connect a machine that has the RAW source code, then use Add project to select its
            folder.
          </p>
        )}
      </dialog>
    </>
  );
}
