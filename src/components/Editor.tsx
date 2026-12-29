import React, { useEffect, useRef } from 'react';
import { EditorView } from '@codemirror/view';
import { EditorState } from '@codemirror/state';
import { basicSetup } from 'codemirror';
export function Editor({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  // Create one editor per mount. The update effect synchronizes later values.
  const initialValue = useRef(value);
  const ref = useRef<HTMLDivElement>(null),
    view = useRef<EditorView | null>(null),
    callback = useRef(onChange);
  callback.current = onChange;
  useEffect(() => {
    if (!ref.current) return;
    view.current = new EditorView({
      parent: ref.current,
      state: EditorState.create({
        doc: initialValue.current,
        extensions: [
          basicSetup,
          EditorView.theme(
            {
              '&': { height: '100%', backgroundColor: '#151a21', color: '#e4e8ec' },
              '.cm-scroller': { overflow: 'auto', fontFamily: 'monospace' },
              '.cm-gutters': { backgroundColor: '#11151a', color: '#7f8d9f', border: 'none' },
              '.cm-activeLine': { backgroundColor: '#ffffff08' },
              '.cm-activeLineGutter': { backgroundColor: '#ffffff08' },
              '.cm-cursor': { borderLeftColor: '#72dec3' },
            },
            { dark: true },
          ),
          EditorView.updateListener.of((u) => {
            if (u.docChanged) callback.current(u.state.doc.toString());
          }),
        ],
      }),
    });
    return () => view.current?.destroy();
  }, []);
  useEffect(() => {
    const v = view.current;
    if (v && v.state.doc.toString() !== value)
      v.dispatch({ changes: { from: 0, to: v.state.doc.length, insert: value } });
  }, [value]);
  return <div className="editor" ref={ref} />;
}
