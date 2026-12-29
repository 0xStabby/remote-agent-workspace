import React, { useCallback, useEffect, useRef, useState } from 'react';
import { readAttachment, type Attachment } from '../lib/attachments';

type Point = { x: number; y: number };
type Mark = { tool: 'pen' | 'arrow' | 'box'; color: string; width: number; points: Point[] };
export function ImageMarkup({
  image,
  maxBytes,
  onSave,
  onClose,
}: {
  image: Attachment;
  maxBytes: number;
  onSave: (image: Attachment) => void;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null),
    canvas = useRef<HTMLCanvasElement>(null),
    source = useRef<HTMLImageElement | null>(null),
    draft = useRef<Mark | null>(null);
  const [marks, setMarks] = useState<Mark[]>([]),
    [tool, setTool] = useState<Mark['tool']>('pen'),
    [color, setColor] = useState('#ff3535'),
    [width, setWidth] = useState(5),
    [ready, setReady] = useState(false),
    [busy, setBusy] = useState(false),
    [message, setMessage] = useState('');
  const pointer = useRef<number | null>(null);
  const paint = useCallback((list: Mark[]) => {
    const c = canvas.current,
      base = source.current;
    if (!c || !base) return;
    const ctx = c.getContext('2d');
    if (!ctx) return;
    ctx.clearRect(0, 0, c.width, c.height);
    ctx.drawImage(base, 0, 0);
    for (const m of list) {
      const a = m.points[0],
        b = m.points[m.points.length - 1];
      ctx.strokeStyle = m.color;
      ctx.fillStyle = m.color;
      ctx.lineWidth = m.width;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.beginPath();
      if (m.tool === 'box') ctx.strokeRect(a.x, a.y, b.x - a.x, b.y - a.y);
      else if (m.tool === 'pen') {
        ctx.moveTo(a.x, a.y);
        for (const p of m.points) ctx.lineTo(p.x, p.y);
        ctx.stroke();
        if (m.points.length === 1) {
          ctx.beginPath();
          ctx.arc(a.x, a.y, m.width / 2, 0, Math.PI * 2);
          ctx.fill();
        }
      } else {
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
        const angle = Math.atan2(b.y - a.y, b.x - a.x),
          head = m.width * 4;
        ctx.moveTo(
          b.x - head * Math.cos(angle - Math.PI / 6),
          b.y - head * Math.sin(angle - Math.PI / 6),
        );
        ctx.lineTo(b.x, b.y);
        ctx.lineTo(
          b.x - head * Math.cos(angle + Math.PI / 6),
          b.y - head * Math.sin(angle + Math.PI / 6),
        );
        ctx.stroke();
      }
    }
  }, []);
  useEffect(() => {
    const d = dialog.current!;
    const previous = d.ownerDocument.activeElement as HTMLElement | null;
    d.showModal();
    const img = d.ownerDocument.createElement('img');
    let disposed = false;
    img.onload = () => {
      if (disposed) return;
      const c = canvas.current!;
      c.width = img.naturalWidth;
      c.height = img.naturalHeight;
      source.current = img;
      paint([]);
      setReady(true);
    };
    img.onerror = () => setMessage('Could not open this image. Cancel and try another file.');
    img.src = image.url;
    return () => {
      disposed = true;
      d.close();
      previous?.focus();
    };
  }, [image.url, paint]);
  useEffect(() => {
    paint(marks);
  }, [marks, paint]);
  function point(e: React.PointerEvent<HTMLCanvasElement>): Point {
    const c = e.currentTarget,
      r = c.getBoundingClientRect();
    return {
      x: Math.max(0, Math.min(c.width, ((e.clientX - r.left) * c.width) / r.width)),
      y: Math.max(0, Math.min(c.height, ((e.clientY - r.top) * c.height) / r.height)),
    };
  }
  function finish(e: React.PointerEvent<HTMLCanvasElement>, cancel = false) {
    if (pointer.current !== e.pointerId) return;
    const m = draft.current;
    draft.current = null;
    pointer.current = null;
    if (m && !cancel) {
      m.points.push(point(e));
      setMarks((current) => [...current, m]);
    } else paint(marks);
  }
  async function exportImage(action: 'save' | 'copy' | 'download') {
    if (busy || !ready) return;
    setBusy(true);
    setMessage('');
    try {
      const c = canvas.current!;
      const blobPromise = new Promise<Blob>((resolve, reject) =>
        c.toBlob(
          (blob) => (blob ? resolve(blob) : reject(Error('Could not export image.'))),
          'image/png',
        ),
      );
      if (action === 'copy') {
        const win = c.ownerDocument.defaultView!;
        const Item = (win as unknown as { ClipboardItem: typeof ClipboardItem }).ClipboardItem;
        if (!win.navigator.clipboard?.write || !Item)
          throw Error('Image copying is unavailable in this browser. Use Download instead.');
        await win.navigator.clipboard.write([new Item({ 'image/png': blobPromise })]);
        setMessage('Image copied.');
      } else {
        const blob = await blobPromise;
        const name = image.name.replace(/\.[^.]+$/, '') + '-marked.png';
        if (action === 'save') {
          if (blob.size > maxBytes)
            throw Error(
              'Edited images must total 20 MB or less. Download this image or remove another attachment.',
            );
          const edited = await readAttachment(new File([blob], name, { type: 'image/png' }));
          onSave({ ...edited, id: image.id });
        } else {
          const url = URL.createObjectURL(blob),
            a = c.ownerDocument.createElement('a');
          a.href = url;
          a.download = name;
          a.click();
          setTimeout(() => URL.revokeObjectURL(url), 1000);
          setMessage('Image downloaded.');
        }
      }
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Could not export image.');
    } finally {
      setBusy(false);
    }
  }
  return (
    <dialog
      ref={dialog}
      className="imageMarkup"
      aria-label="Mark up image"
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) onClose();
      }}
    >
      <header>
        <strong>Mark up image</strong>
        <button type="button" disabled={busy} onClick={onClose}>
          Cancel
        </button>
      </header>
      <div className="markupTools" aria-label="Drawing tools">
        {(['pen', 'arrow', 'box'] as const).map((value) => (
          <button
            type="button"
            key={value}
            aria-pressed={tool === value}
            onClick={() => setTool(value)}
          >
            {value === 'pen' ? 'Draw' : value === 'arrow' ? 'Arrow' : 'Box'}
          </button>
        ))}
        <label>
          Color{' '}
          <input
            type="color"
            aria-label="Markup color"
            value={color}
            onChange={(e) => setColor(e.target.value)}
          />
        </label>
        <label>
          Size{' '}
          <input
            type="range"
            aria-label="Stroke size"
            min="2"
            max="20"
            value={width}
            onChange={(e) => setWidth(Number(e.target.value))}
          />
        </label>
        <button
          type="button"
          disabled={!marks.length || busy}
          onClick={() => setMarks((current) => current.slice(0, -1))}
        >
          Undo
        </button>
        <button type="button" disabled={!marks.length || busy} onClick={() => setMarks([])}>
          Reset
        </button>
      </div>
      <div className="markupSurface">
        <canvas
          ref={canvas}
          aria-label="Image drawing canvas"
          onPointerDown={(e) => {
            if (!ready || busy || pointer.current !== null || e.button !== 0) return;
            e.preventDefault();
            e.currentTarget.setPointerCapture(e.pointerId);
            pointer.current = e.pointerId;
            draft.current = {
              tool,
              color,
              width:
                (width * e.currentTarget.width) / e.currentTarget.getBoundingClientRect().width,
              points: [point(e)],
            };
            paint([...marks, draft.current]);
          }}
          onPointerMove={(e) => {
            if (pointer.current !== e.pointerId || !draft.current) return;
            const m = draft.current;
            if (m.tool === 'pen') m.points.push(point(e));
            else m.points = [m.points[0], point(e)];
            paint([...marks, m]);
          }}
          onPointerUp={(e) => finish(e)}
          onPointerCancel={(e) => finish(e, true)}
          onLostPointerCapture={(e) => finish(e, true)}
        />
      </div>
      <small>Draw with your mouse, pen, or finger. Edits are saved as a still PNG image.</small>
      {message && <p role="status">{message}</p>}
      <footer>
        <button type="button" disabled={!ready || busy} onClick={() => void exportImage('copy')}>
          Copy image
        </button>
        <button
          type="button"
          disabled={!ready || busy}
          onClick={() => void exportImage('download')}
        >
          Download
        </button>
        <button
          type="button"
          className="primary"
          disabled={!ready || busy}
          onClick={() => void exportImage('save')}
        >
          {busy ? 'Working…' : 'Use image'}
        </button>
      </footer>
    </dialog>
  );
}
