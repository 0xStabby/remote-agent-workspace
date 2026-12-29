import React, { useEffect, useRef, useState } from 'react';
import { Terminal as XTerm } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import '@xterm/xterm/css/xterm.css';
export function Terminal({ project }: { project: string }) {
  const ref = useRef<HTMLDivElement>(null),
    [retry, setRetry] = useState(0),
    [state, setState] = useState('Connecting');
  useEffect(() => {
    if (!ref.current) return;
    const terminal = new XTerm({
      fontSize: 13,
      fontFamily: 'monospace',
      theme: { background: '#101419', foreground: '#e4e8ec', cursor: '#72dec3' },
      scrollback: 3000,
    });
    const fit = new FitAddon();
    terminal.loadAddon(fit);
    terminal.open(ref.current);
    const ws = new WebSocket(
      `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/api/terminal?project=${encodeURIComponent(project)}`,
    );
    ws.onopen = () => {
      setState('Connected');
      fit.fit();
      ws.send(JSON.stringify({ type: 'resize', cols: terminal.cols, rows: terminal.rows }));
    };
    ws.onmessage = (e) => {
      const m = JSON.parse(e.data);
      if (m.type === 'output') terminal.write(m.text);
    };
    ws.onclose = () => setState('Disconnected — tmux session stays on the VM');
    ws.onerror = () => setState('Connection failed');
    const input = terminal.onData((text) => {
      if (ws.readyState === 1) ws.send(JSON.stringify({ type: 'input', text }));
    });
    const resize = new ResizeObserver(() => {
      fit.fit();
      if (ws.readyState === 1)
        ws.send(JSON.stringify({ type: 'resize', cols: terminal.cols, rows: terminal.rows }));
    });
    resize.observe(ref.current);
    return () => {
      resize.disconnect();
      input.dispose();
      ws.close();
      terminal.dispose();
    };
  }, [project, retry]);
  return (
    <>
      <div className="toolbar">
        <small>{state}</small>
        <button onClick={() => setRetry((x) => x + 1)}>Reconnect</button>
      </div>
      <div className="terminal" ref={ref} />
    </>
  );
}
