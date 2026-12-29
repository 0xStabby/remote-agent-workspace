import React, { useState } from 'react';
import type { Pending } from '../lib/types';
import { api } from '../lib/api';
export function Approval({ request, onChange }: { request: Pending; onChange: () => void }) {
  const [answers, setAnswers] = useState<Record<string, string>>({}),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false);
  const q = request.params;
  async function respond(decision?: string) {
    setBusy(true);
    try {
      await api('requests/respond', {
        host: request.host,
        id: String(request.id),
        epoch: request.epoch,
        decision,
        answers: Object.fromEntries(Object.entries(answers).map(([id, text]) => [id, [text]])),
      });
      onChange();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }
  const question = request.method === 'item/tool/requestUserInput';
  const supported = [
    'item/commandExecution/requestApproval',
    'item/fileChange/requestApproval',
    'execCommandApproval',
    'applyPatchApproval',
  ].includes(request.method);
  return (
    <section className="approval">
      <div className="eyebrow">NEEDS YOUR ATTENTION · {request.host}</div>
      <h3>
        {question
          ? 'Codex has a question'
          : supported
            ? 'Review this action'
            : 'Action in another client'}
      </h3>
      {q.cwd && <code>{q.cwd}</code>}
      {q.reason && <p>{q.reason}</p>}
      {q.command && <pre>{Array.isArray(q.command) ? q.command.join(' ') : q.command}</pre>}
      {question ? (
        (q.questions || []).map((x: any) => (
          <label key={x.id}>
            {x.question}
            <div className="choices">
              {x.options?.map((o: any) => (
                <button key={o.label} onClick={() => setAnswers({ ...answers, [x.id]: o.label })}>
                  {o.label}
                </button>
              ))}
            </div>
            <input
              value={answers[x.id] || ''}
              onChange={(e) => setAnswers({ ...answers, [x.id]: e.target.value })}
            />
          </label>
        ))
      ) : (
        <details>
          <summary>Request details</summary>
          <pre>{JSON.stringify(q, null, 2)}</pre>
        </details>
      )}
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      <div className="actions">
        {question ? (
          <button className="primary" disabled={busy} onClick={() => respond()}>
            Send answer
          </button>
        ) : supported ? (
          <>
            <button disabled={busy} className="primary" onClick={() => respond('accept')}>
              Allow once
            </button>
            <button disabled={busy} onClick={() => respond('decline')}>
              Deny
            </button>
            <button disabled={busy} onClick={() => respond('cancel')}>
              Cancel action
            </button>
          </>
        ) : (
          <p>
            Complete this request in ChatGPT Remote. This client does not yet support{' '}
            {request.method}.
          </p>
        )}
      </div>
    </section>
  );
}
