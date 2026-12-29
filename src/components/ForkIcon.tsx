import React from 'react';
import { GitFork } from 'lucide-react';
export function ForkIcon({ session }: { session: { forkedFromId?: string | null } }) {
  return session.forkedFromId ? (
    <span
      className="forkIcon"
      role="img"
      aria-label="Forked conversation"
      title="Forked conversation"
    >
      <GitFork size={14} aria-hidden="true" />
    </span>
  ) : null;
}
