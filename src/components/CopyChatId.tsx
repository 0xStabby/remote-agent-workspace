import React, { useEffect, useState } from 'react';

export function CopyChatId({ id }: { id: string }) {
  const [status, setStatus] = useState<'idle' | 'copied' | 'failed'>('idle');
  useEffect(() => {
    setStatus('idle');
  }, [id]);
  useEffect(() => {
    if (status === 'copied') {
      const timer = setTimeout(() => setStatus('idle'), 2500);
      return () => clearTimeout(timer);
    }
  }, [status]);
  return (
    <>
      <button
        type="button"
        onClick={async (e) => {
          const clipboard = e.currentTarget.ownerDocument.defaultView?.navigator.clipboard;
          try {
            if (!clipboard) throw new Error('Clipboard unavailable');
            await clipboard.writeText(id);
            setStatus('copied');
          } catch {
            setStatus('failed');
          }
        }}
      >
        {status === 'copied' ? 'Copied!' : 'Copy chat ID'}
      </button>
      {status === 'copied' && (
        <span role="status" className="muted">
          Chat ID copied.
        </span>
      )}
      {status === 'failed' && (
        <p role="alert" className="error">
          Could not copy. Chat ID: <code>{id}</code>
        </p>
      )}
    </>
  );
}
