import React, { useMemo, useState } from 'react';
import type { FileUpdateChange } from '../../server/protocol-0.154/v2/FileUpdateChange';
import { parseFileDiff } from '../lib/file-diff';
import './file-changes.css';
function Counts({ added, removed }: { added: number; removed: number }) {
  return (
    <span className="diffCounts">
      <span className="diffAdded" aria-label={`${added} lines added`}>
        +{added}
      </span>
      <span className="diffRemoved" aria-label={`${removed} lines removed`}>
        −{removed}
      </span>
    </span>
  );
}
function FileDiff({ change, initialOpen }: { change: FileUpdateChange; initialOpen: boolean }) {
  const [open, setOpen] = useState(initialOpen),
    [wrap, setWrap] = useState(true),
    [limit, setLimit] = useState(300);
  const lines = useMemo(
    () => parseFileDiff(change.diff, change.kind.type),
    [change.diff, change.kind.type],
  );
  const added = lines.filter((l) => l.kind === 'added').length,
    removed = lines.filter((l) => l.kind === 'removed').length;
  const label =
    change.kind.type === 'add'
      ? 'Added'
      : change.kind.type === 'delete'
        ? 'Deleted'
        : change.kind.move_path
          ? 'Renamed'
          : 'Modified';
  return (
    <section className="diffFile">
      <button className="diffFileHeader" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span aria-hidden="true">{open ? '▾' : '▸'}</span>
        <span className="diffPath">
          {change.path}
          {change.kind.type === 'update' && change.kind.move_path && (
            <>
              <span className="muted"> → </span>
              {change.kind.move_path}
            </>
          )}
        </span>
        <span className="diffKind">{label}</span>
        <Counts added={added} removed={removed} />
      </button>
      {open && (
        <>
          <div className="diffToolbar">
            <span>Old / new line</span>
            <button aria-pressed={wrap} onClick={() => setWrap(!wrap)}>
              Wrap lines
            </button>
          </div>
          {lines.length ? (
            <div
              className={'diffViewport' + (wrap ? ' diffWrap' : '')}
              tabIndex={0}
              role="region"
              aria-label={`Diff for ${change.path}`}
            >
              <div className="diffLines">
                {lines.slice(0, limit).map((line, i) => (
                  <div className={'diffLine ' + line.kind} key={i}>
                    <span className="diffNumber" aria-hidden="true">
                      {line.oldLine}
                    </span>
                    <span className="diffNumber" aria-hidden="true">
                      {line.newLine}
                    </span>
                    <span className="diffSign" aria-hidden="true">
                      {line.kind === 'added' ? '+' : line.kind === 'removed' ? '−' : ''}
                    </span>
                    <code>{line.text || ' '}</code>
                  </div>
                ))}
              </div>
            </div>
          ) : (
            <p className="diffEmpty">No text diff provided.</p>
          )}
          {lines.length > limit && (
            <button className="diffMore" onClick={() => setLimit((n) => n + 300)}>
              Show next {Math.min(300, lines.length - limit)} lines ({lines.length - limit}{' '}
              remaining)
            </button>
          )}
        </>
      )}
    </section>
  );
}
export function FileChanges({
  changes,
  status,
  onInspect,
}: {
  changes: FileUpdateChange[];
  status: string;
  onInspect?: () => void;
}) {
  const labels: Record<string, string> = {
    inProgress: 'Editing',
    completed: 'Completed',
    failed: 'Failed',
    declined: 'Declined',
  };
  return (
    <div className="fileChanges" onPointerDownCapture={onInspect} onFocusCapture={onInspect}>
      <div className="diffHeading">
        <strong>
          {changes.length} {changes.length === 1 ? 'file' : 'files'} changed
        </strong>
        <span className={'diffStatus ' + status}>{labels[status] || status}</span>
      </div>
      {changes.map((change, i) => (
        <FileDiff key={change.path + ':' + i} change={change} initialOpen={changes.length === 1} />
      ))}
      {!changes.length && <p className="diffEmpty">Waiting for file changes…</p>}
    </div>
  );
}
