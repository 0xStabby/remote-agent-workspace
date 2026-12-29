# Shared React chat

The source for `@0xstabby/ai-chat-react` lives in `src/ai-chat`. Workspace imports the source directly.
Its chat owns the session API, stream reconciliation, attachments, approvals, model controls and
fork semantics. The transcript adapter supplies tool groups, work timing, link permissions and
artifact rendering. Any plugin using that adapter inherits shared transcript improvements.

## Add chat to another app

The [standalone React package](https://github.com/0xStabby/ai-chat-react) includes a compiled panel, reusable components and TypeScript declarations. RAW uses the bundled source so a fresh checkout builds independently.

```sh
npm install @0xstabby/ai-chat-react
```

```tsx
import { AIChat, readChat, type ChatTransport } from '@0xstabby/ai-chat-react/panel';
import '@0xstabby/ai-chat-react/panel.css';

const transport: ChatTransport = async function* (messages, signal) {
  const response = await fetch('/api/chat', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ messages }),
    signal,
  });
  yield* readChat(response);
};

export function Assistant({ projectId }: { projectId: string }) {
  return <AIChat conversationId={'editor:' + projectId} transport={transport} />;
}
```

Mount the panel inside a flex column of bounded height. Override `--chat-accent`, `--chat-text`
and `--chat-surface` on its parent. The panel stores up to 100 entries per conversation in
session storage and passes up to 12 recent lines to the transport. Scope IDs to the application,
account and project. Use a separate transport for server-backed threads. Closing an unmounted
panel cancels its request. For custom hosts, compose the exported Transcript, Message, Activity,
ChatMarkdown, Composer and useTranscriptFollow directly.

## Server boundary

Each app authenticates and authorizes requests, loads its own context, enforces size and
concurrency limits, and owns its tool policy. The optional server-only `@0xstabby/ai-chat-react/codex`
export yields text from a local authenticated Codex CLI in an ephemeral read-only conversation.
Use this adapter only in trusted local applications. Do not proxy workspace credentials or
accept client-controlled instructions, model arguments, paths or arbitrary tool definitions.
Abort on disconnect. Send one JSON object per line with a string `delta`, followed by
`{"done":true}` on success or a safe string `error` on failure.

Run `pnpm typecheck`, `pnpm exec vitest run tests/ai-chat.test.ts` and the consuming apps'
browser tests.
