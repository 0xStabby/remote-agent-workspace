import { coreWidgets } from '../lib/types';
import { Select } from './Select';
import React, { useState } from 'react';
import type { Project, ToolWidget } from '../lib/types';
import { projectForDirectory } from '../lib/projects';
export function WidgetPicker({
  projects,
  initial,
  onAdd,
  onClose,
}: {
  projects: Project[];
  initial?: string;
  onAdd: (widget: ToolWidget) => void;
  onClose: () => void;
}) {
  const choices = projects.flatMap((p) =>
    p.locations?.length ? p.locations.map((l) => projectForDirectory(p, l.path)) : [p],
  );
  const [projectId, setProjectId] = useState(initial || choices[0]?.id || '');
  return (
    <div className="modalBackdrop">
      <section className="modal" role="dialog" aria-label="Add widget">
        <header>
          <h2>Add widget</h2>
          <button onClick={onClose}>Close</button>
        </header>
        <label>
          Project directory
          <Select
            aria-label="Project directory"
            value={projectId}
            onChange={(e) => setProjectId(e.target.value)}
          >
            {choices.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name} · {p.host} · {p.path}
              </option>
            ))}
          </Select>
        </label>
        <p>
          Widgets stay attached to this directory. Drag their tabs to arrange or split your layout.
        </p>
        {!choices.length && <p>Save a project from the navigation to enable its tools.</p>}
        <div className="widgetChoices">
          {coreWidgets.map((kind) => (
            <button
              key={kind}
              disabled={!projectId}
              onClick={() => onAdd({ id: 'widget:' + crypto.randomUUID(), projectId, kind })}
            >
              {kind}
              <small>
                {kind === 'Project Tools'
                  ? 'All four tools together'
                  : kind === 'Terminal'
                    ? 'Project shell'
                    : kind === 'Files'
                      ? 'Browse and edit files'
                      : kind === 'Git'
                        ? 'Repository operations'
                        : 'Private app previews'}
              </small>
            </button>
          ))}
        </div>
      </section>
    </div>
  );
}
