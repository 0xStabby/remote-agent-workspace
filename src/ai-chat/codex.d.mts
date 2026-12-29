export function codexReply(options: {
  instructions: string;
  context: unknown;
  messages: { role: 'user' | 'assistant'; text: string }[];
  signal: AbortSignal;
  model?: string | undefined;
}): AsyncGenerator<string>;
