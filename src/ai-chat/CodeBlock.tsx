import React, { useEffect, useRef, useState } from 'react';
import { Check, Copy } from 'lucide-react';
import './code-block.css';

export function CodeBlock({ children, ...props }: React.ComponentPropsWithoutRef<'pre'>) {
  const block = useRef<HTMLPreElement>(null);
  const [status, setStatus] = useState<'idle' | 'copied' | 'failed'>('idle');
  useEffect(() => {
    if (status === 'copied') {
      const timer = setTimeout(() => setStatus('idle'), 2500);
      return () => clearTimeout(timer);
    }
  }, [status]);
  async function copy() {
    const element = block.current;
    if (!element) return;
    setStatus('idle');
    try {
      const clipboard = element.ownerDocument.defaultView?.navigator.clipboard;
      if (!clipboard) throw new Error('Clipboard unavailable');
      await clipboard.writeText(element.textContent || '');
      setStatus('copied');
    } catch {
      setStatus('failed');
    }
  }
  return (
    <div className="codeBlock">
      <div className="codeBlockToolbar">
        <span role="status">
          {status === 'copied'
            ? 'Copied!'
            : status === 'failed'
              ? 'Could not copy. Select the code to copy manually.'
              : ''}
        </span>
        <button
          type="button"
          aria-label="Copy code"
          title={status === 'copied' ? 'Copied!' : 'Copy code'}
          onClick={() => void copy()}
        >
          {status === 'copied' ? <Check size={15} /> : <Copy size={15} />}
        </button>
      </div>
      <pre {...props} ref={block}>
        {children}
      </pre>
    </div>
  );
}
