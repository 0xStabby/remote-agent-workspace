// Reduce one authoritative history page to a small read-only preview. Never store it.
export function sessionPreview(page: any) {
  const turn = page.data?.[0];
  const messages = (turn?.items || [])
    .flatMap((item: any) => {
      if (item.type === 'agentMessage' && typeof item.text === 'string')
        return [{ role: 'assistant', text: item.text.slice(0, 2500) }];
      if (item.type === 'userMessage')
        return [
          {
            role: 'user',
            text: (item.content || [])
              .filter((c: any) => c.type === 'text')
              .map((c: any) => c.text)
              .join('\n')
              .slice(0, 2500),
          },
        ];
      return [];
    })
    .filter((m: any) => m.text.trim())
    .slice(-3);
  const tools = (turn?.items || []).filter(
    (i: any) => !['agentMessage', 'userMessage', 'reasoning'].includes(i.type),
  );
  const last = tools.at(-1);
  return {
    messages,
    turnId: turn?.id || null,
    turnStatus: turn?.status || null,
    operation: last ? String(last.type).replace(/([a-z])([A-Z])/g, '$1 $2') : null,
  };
}
