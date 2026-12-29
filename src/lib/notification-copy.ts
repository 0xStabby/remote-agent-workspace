export function notificationText(value: unknown, limit: number) {
  if (typeof value !== 'string') return '';
  const plain = value
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/^\s{0,3}(?:#{1,6}\s+|>\s*|[-*+]\s+)/gm, '')
    .replace(/```[^\n]*\n?/g, '')
    .replace(/[*`~]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return plain.length > limit ? plain.slice(0, limit - 1).trimEnd() + '…' : plain;
}
export function replyPreview(items: any[] | undefined) {
  const messages = (items || []).filter(
    (item) => item.type === 'agentMessage' && typeof item.text === 'string' && item.text.trim(),
  );
  return notificationText(
    (messages.findLast((item) => item.phase === 'final_answer') || messages.at(-1))?.text,
    240,
  );
}
