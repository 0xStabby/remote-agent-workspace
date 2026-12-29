import React, { useMemo, useState } from 'react';
import { X } from 'lucide-react';
import type { Turn } from '../lib/types';
import { conversationChanges } from '../lib/conversation-changes';
import { FileChanges } from './FileChanges';
import './conversation-changes.css';
export function ConversationChanges({ turn }: { turn?: Turn }) {
  const [open, setOpen] = useState(false);
  const { changes, files, added, removed } = useMemo(() => conversationChanges(turn), [turn]);
  if (!files) return null;
  return (
    <div className="conversationChanges">
      <button
        className="changesPill"
        aria-label={`Review ${files} changed ${files === 1 ? 'file' : 'files'}, ${added} lines added, ${removed} lines removed`}
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        <span>
          {files} {files === 1 ? 'file' : 'files'}
        </span>
        <span className="diffAdded">+{added.toLocaleString()}</span>
        <span className="diffRemoved">−{removed.toLocaleString()}</span>
      </button>
      {open && (
        <section className="changesCard" aria-label="Latest turn changes">
          <header>
            <strong>Latest turn changes</strong>
            <button aria-label="Close changes" onClick={() => setOpen(false)}>
              <X size={16} />
            </button>
          </header>
          <p className="muted">
            Recorded edits in this turn. Repeated edits count separately; these are not net
            repository totals.
          </p>
          <FileChanges changes={changes} status="completed" />
        </section>
      )}
    </div>
  );
}
