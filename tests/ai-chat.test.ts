import { expect, test } from 'vitest';
import { readChat } from '../src/ai-chat/panel';
import { renderToStaticMarkup } from 'react-dom/server';
import { createElement } from 'react';
import { ChatMarkdown, Transcript } from '../src/ai-chat';

async function drain(response: Response) {
  const deltas: string[] = [];
  for await (const delta of readChat(response)) deltas.push(delta);
  return deltas;
}
test('chat handles split UTF-8 across network packets and stops at the end frame', async () => {
  const bytes = new TextEncoder().encode('{"delta":"🍎"}\n{"delta":" pie"}\n{"done":true}\n');
  const response = new Response(
    new ReadableStream({
      start(c) {
        for (const byte of bytes) c.enqueue(new Uint8Array([byte]));
        c.close();
      },
    }),
  );
  expect(await drain(response)).toEqual(['🍎', ' pie']);
});
test('a partial reply and a protocol error are not treated as completed replies', async () => {
  await expect(drain(new Response('{"delta":"Hello"}\n'))).rejects.toThrow('ended early');
  await expect(drain(new Response('{"error":"Please retry"}\n'))).rejects.toThrow('Please retry');
});
test('default Markdown supports tables and code without contacting external image hosts', () => {
  const html = renderToStaticMarkup(
    createElement(ChatMarkdown, {
      children: '|A|B|\n|-|-|\n|1|2|\n\n~~~\nexample\n~~~\n\n![alt](https://invalid.example/a.jpg)',
    }),
  );
  expect(html).toContain('<table>');
  expect(html).toContain('Copy code');
  expect(html).not.toContain('<img');
});
test('transcript windows older entries while preserving adjacent work grouping', () => {
  const html = renderToStaticMarkup(
    createElement(Transcript<number>, {
      items: Array.from({ length: 62 }, (_, i) => i),
      itemKey: String,
      renderItem: (n) => String(n) + ',',
      groupWork: {
        key: (n) => (n > 58 ? 'work' : undefined),
        wrap: (_, children) => createElement('aside', {}, children),
      },
    }),
  );
  expect(html).toContain('Show 2 earlier items');
  expect(html).toContain('<aside>59,60,61,</aside>');
});
