import React, { useEffect, useRef, useState } from 'react';
import { ArrowDown, ArrowUp, Square, RotateCcw, Trash2 } from 'lucide-react';
import { ChatMarkdown, Composer, Message, Transcript, useTranscriptFollow } from './index';
export type ChatLine = { role: 'user' | 'assistant'; text: string };
export type ChatTransport = (messages: ChatLine[], signal: AbortSignal) => AsyncIterable<string>;
type Props = {
  conversationId: string;
  transport: ChatTransport;
  agent?: string;
  placeholder?: string;
  intro?: React.ReactNode;
  suggestions?: string[];
  footer?: React.ReactNode;
};
type Entry = ChatLine & { id: string; incomplete?: boolean };
function restore(key: string): Entry[] {
  try {
    const data: unknown = JSON.parse(sessionStorage.getItem(key) ?? '[]');
    if (
      Array.isArray(data) &&
      data.every(
        (x) =>
          x &&
          typeof x.id === 'string' &&
          typeof x.text === 'string' &&
          ['assistant', 'user'].includes(x.role),
      )
    )
      return data;
  } catch {}
  return [];
}
export function AIChat(props: Props) {
  return <Conversation key={props.conversationId} {...props} />;
}
function Conversation({
  conversationId,
  transport,
  agent = 'Codex',
  placeholder = 'Message Codex…',
  intro,
  suggestions,
  footer,
}: Props) {
  const key = 'ai-chat.v1:' + conversationId;
  const [entries, setEntries] = useState(() => restore(key));
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [persistError, setPersistError] = useState(false);
  const job = useRef<AbortController | null>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const { scroll, body, away, follow, pause } = useTranscriptFollow(entries);
  useEffect(
    () => () => {
      job.current?.abort();
      job.current = null;
    },
    [],
  );
  useEffect(() => {
    if (busy) return;
    try {
      if (entries.length) sessionStorage.setItem(key, JSON.stringify(entries.slice(-100)));
      else sessionStorage.removeItem(key);
      setPersistError(false);
    } catch {
      setPersistError(true);
    }
  }, [entries, key, busy]);
  async function send(text: string, history: Entry[]) {
    const prompt = text.trim();
    if (!prompt || job.current) return;
    const controller = new AbortController();
    job.current = controller;
    const id = crypto.randomUUID();
    const sent: Entry[] = [...history, { id, role: 'user', text: prompt }];
    let answer = '';
    function render(incomplete: boolean) {
      if (job.current === controller)
        setEntries([...sent, { id: id + '-reply', role: 'assistant', text: answer, incomplete }]);
    }
    setDraft('');
    setError('');
    setBusy(true);
    follow();
    render(true);
    try {
      const context = sent
        .filter((x) => !x.incomplete)
        .slice(-12)
        .map(({ role, text }) => ({ role, text }));
      for await (const chunk of transport(context, controller.signal)) {
        if (controller.signal.aborted) break;
        answer += chunk;
        render(true);
      }
      if (controller.signal.aborted) throw new Error('Stopped');
      if (!answer.trim()) throw new Error('No response received.');
      render(false);
    } catch (cause) {
      if (job.current === controller)
        setError(
          controller.signal.aborted
            ? 'Reply stopped.'
            : cause instanceof Error
              ? cause.message
              : 'Could not send message.',
        );
    } finally {
      if (job.current === controller) {
        job.current = null;
        setBusy(false);
      }
    }
  }
  const last = entries.at(-1);
  const previous = entries.at(-2);
  return (
    <div className="ai-chat-panel">
      <div
        className="ac-history"
        role="log"
        aria-label="Conversation"
        aria-live="polite"
        aria-busy={busy}
        ref={scroll}
      >
        <div ref={body}>
          {!entries.length && (
            <div className="ac-intro">
              {intro}
              {suggestions?.map((s) => (
                <button
                  key={s}
                  type="button"
                  onClick={() => {
                    setDraft(s);
                    field.current?.focus();
                  }}
                >
                  {s}
                </button>
              ))}
            </div>
          )}
          <Transcript
            items={entries}
            itemKey={(item) => item.id}
            onShowEarlier={pause}
            renderItem={(item) => (
              <Message
                key={item.id}
                user={item.role === 'user'}
                role={item.role === 'user' ? 'You' : agent}
              >
                {item.role === 'user' ? (
                  <div className="ac-prompt">{item.text}</div>
                ) : (
                  <ChatMarkdown>{item.text}</ChatMarkdown>
                )}
                {item.incomplete && (
                  <small role="status">
                    {item === last && busy
                      ? item.text
                        ? 'Writing…'
                        : 'Thinking…'
                      : 'Incomplete reply'}
                  </small>
                )}
              </Message>
            )}
          />
          {error && <div role="alert">{error}</div>}
          {!busy && previous?.role === 'user' && last?.incomplete && (
            <button type="button" onClick={() => void send(previous.text, entries.slice(0, -2))}>
              <RotateCcw size={14} /> Retry
            </button>
          )}
        </div>
      </div>
      {away && (
        <button type="button" className="ac-latest" onClick={follow}>
          <ArrowDown size={14} /> Latest
        </button>
      )}
      <Composer
        ref={field}
        value={draft}
        onText={setDraft}
        aria-label={'Message ' + agent}
        placeholder={placeholder}
        rows={3}
        maxLength={8000}
        onSend={() => void send(draft, entries)}
      >
        <div className="ac-actions">
          <button
            type="button"
            aria-label="Clear chat"
            title="Clear chat"
            disabled={busy || !entries.length}
            onClick={() => {
              if (window.confirm('Clear this conversation?')) {
                setError('');
                setEntries([]);
                follow();
              }
            }}
          >
            <Trash2 size={16} />
          </button>
          <small>{persistError ? 'History unavailable' : footer}</small>
          {busy ? (
            <button className="ac-send" type="button" onClick={() => job.current?.abort()}>
              <Square size={13} /> Stop
            </button>
          ) : (
            <button className="ac-send" disabled={!draft.trim()} type="submit">
              <ArrowUp size={16} /> Send
            </button>
          )}
        </div>
      </Composer>
    </div>
  );
}

// Newline-delimited JSON keeps deltas, upstream errors and premature EOF distinct.
export async function* readChat(response: Response): AsyncGenerator<string> {
  if (!response.ok || !response.body) {
    const failure = await response.json().catch(() => null);
    throw Error(failure?.error?.message || 'Could not start chat.');
  }
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = '';
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) throw Error('The connection ended early.');
      buffer += value;
      let end;
      while ((end = buffer.indexOf('\n')) >= 0) {
        const event = JSON.parse(buffer.slice(0, end));
        buffer = buffer.slice(end + 1);
        if (event.done) return;
        if (event.error) throw Error(event.error);
        if (typeof event.delta === 'string') yield event.delta;
      }
    }
  } finally {
    await reader.cancel();
  }
}
