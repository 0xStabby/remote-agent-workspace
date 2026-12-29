// Server-only. One ephemeral stdio conversation per request, never the owner's control socket.
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';

export async function* codexReply({ instructions, context, messages, signal, model }) {
  signal.throwIfAborted();
  const cwd = await mkdtemp(join(tmpdir(), 'ai-chat-panel-'));
  const env = Object.fromEntries(
    [
      'HOME',
      'USER',
      'PATH',
      'CODEX_HOME',
      'TMPDIR',
      'SSL_CERT_FILE',
      'SSL_CERT_DIR',
      'HTTPS_PROXY',
      'NO_PROXY',
    ]
      .filter((k) => process.env[k])
      .map((k) => [k, process.env[k]]),
  );
  const child = spawn(
    'codex',
    [
      'app-server',
      '--stdio',
      ...['shell_tool', 'unified_exec', 'apps', 'plugins', 'multi_agent'].flatMap((f) => [
        '--disable',
        f,
      ]),
      '-c',
      'web_search="disabled"',
    ],
    { cwd, env, stdio: ['pipe', 'pipe', 'ignore'] },
  );
  const stop = () => {
    child.kill('SIGKILL');
  };
  const timeout = setTimeout(stop, 120000);
  signal.addEventListener('abort', stop, { once: true });
  const lines = createInterface({ input: child.stdout });
  const closed = new Promise((resolve) => child.once('close', resolve));
  child.on('error', () => lines.close());
  child.stdin.on('error', () => lines.close());
  const send = (msg) => child.stdin.write(JSON.stringify(msg) + '\n');
  let done = false,
    lastId,
    size = 0;
  try {
    signal.throwIfAborted();
    send({
      id: 1,
      method: 'initialize',
      params: { clientInfo: { name: 'ai_chat', title: 'AI Chat', version: '0.1.1' } },
    });
    for await (const line of lines) {
      signal.throwIfAborted();
      const msg = JSON.parse(line);
      if (msg.error) throw Error('Codex could not initialize the conversation.');
      if (msg.method && msg.id != null) {
        send({ id: msg.id, error: { code: -32601, message: 'Interactive tools unavailable' } });
        continue;
      }
      if (msg.id === 1) {
        send({ method: 'initialized' });
        send({
          id: 2,
          method: 'thread/start',
          params: {
            cwd,
            ephemeral: true,
            approvalPolicy: 'never',
            sandbox: 'read-only',
            developerInstructions: instructions,
            ...(model ? { model } : {}),
          },
        });
      } else if (msg.id === 2) {
        send({
          id: 3,
          method: 'turn/start',
          params: {
            threadId: msg.result.thread.id,
            input: [
              { type: 'text', text: JSON.stringify({ context, messages }), text_elements: [] },
            ],
          },
        });
      } else if (
        msg.method === 'item/agentMessage/delta' ||
        (msg.method === 'item/completed' && msg.params.item?.type === 'agentMessage')
      ) {
        const id = msg.params.itemId ?? msg.params.item.id;
        if (msg.method === 'item/completed' && id === lastId) continue;
        const part = msg.params.delta ?? msg.params.item.text;
        if (!part) continue;
        size += part.length;
        if (size > 64000) throw Error('Reply length limit reached.');
        if (lastId && id !== lastId) yield '\n\n';
        lastId = id;
        yield part;
      } else if (msg.method === 'turn/completed') {
        done = msg.params.turn.status === 'completed' && size > 0;
        break;
      }
    }
    if (!done) throw Error('Codex stopped before completing a reply.');
  } finally {
    clearTimeout(timeout);
    signal.removeEventListener('abort', stop);
    lines.close();
    child.stdin.end();
    const force = setTimeout(stop, 1200);
    await closed;
    clearTimeout(force);
    await rm(cwd, { recursive: true, force: true });
  }
}
