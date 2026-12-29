type Choice = {
  model: string;
  id: string;
  hidden?: boolean;
  isDefault?: boolean;
  upgradeInfo?: { model: string } | null;
  upgrade?: string | null;
  availabilityNux?: { message: string } | null;
};
function revision(id: string) {
  const slug = id.toLowerCase().split('/').pop()!.replace(/\s+/g, '-');
  const gpt = /^gpt-(\d+)(?:\.(\d+))?(?:\.(\d+))?(-.*)?$/.exec(slug);
  if (gpt)
    return { line: 'gpt' + (gpt[4] || ''), parts: gpt.slice(1, 4).map((x) => Number(x || 0)) };
  const named = /^(.+?)-(\d+)(?:[.-](\d+))?(?:[.-](\d+))?$/.exec(slug);
  if (!named) return;
  return { line: named[1], parts: named.slice(2).map((x) => Number(x || 0)) };
}
export function modelUpgrade<T extends Choice>(
  models: T[],
  selected: string,
  added: string[],
  hidden: (id: string) => boolean,
) {
  const current = models.find((m) =>
    selected ? m.model === selected || m.id === selected : m.isDefault,
  );
  const base = revision(current?.model || selected);
  if (!base) return;
  const upgrade = current?.upgradeInfo?.model || current?.upgrade;
  let best: T | undefined,
    parts = base.parts;
  for (const m of models) {
    if (m.hidden || m === current || m.model === selected) continue;
    const v = revision(m.model);
    if (!v || v.line !== base.line) continue;
    const index = v.parts.findIndex((n, i) => n !== parts[i]);
    if (index >= 0 && v.parts[index] > parts[index]) {
      parts = v.parts;
      best = m;
    }
  }
  if (!best || hidden(best.model)) return;
  return best.model === upgrade ||
    best.id === upgrade ||
    added.includes(best.model) ||
    best.availabilityNux?.message
    ? best
    : undefined;
}
