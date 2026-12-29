import type React from 'react';
import type { GroupDrop } from './conversation-groups';
export type GroupDrag = { layout: string; key: string; whole: boolean };
let active: GroupDrag | null = null;
export function startGroupDrag(e: React.DragEvent, payload: GroupDrag, allowPlain = false) {
  if (!e.shiftKey && !allowPlain) return false;
  if (e.shiftKey) e.stopPropagation();
  active = payload;
  e.dataTransfer.effectAllowed = 'move';
  e.dataTransfer.setData('application/x-workspace-conversation', JSON.stringify(payload));
  return true;
}
export function endGroupDrag() {
  active = null;
  window.dispatchEvent(new Event('workspace-group-drag-end'));
}
export function workspaceDrag(e: React.DragEvent) {
  return active?.whole && e.dataTransfer.types.includes('application/x-workspace-conversation')
    ? active
    : null;
}
export function groupDrag(e: React.DragEvent, layout: string) {
  return active &&
    e.dataTransfer.types.includes('application/x-workspace-conversation') &&
    e.shiftKey &&
    active.layout === layout
    ? active
    : null;
}
export function dropPosition(e: React.DragEvent, root: HTMLElement): GroupDrop {
  const panel = (e.target as HTMLElement).closest<HTMLElement>('[data-inner-panel]');
  const target = panel && root.contains(panel) ? panel : root,
    rect = target.getBoundingClientRect();
  const x = (e.clientX - rect.left) / rect.width,
    y = (e.clientY - rect.top) / rect.height;
  const location =
    x < 0.23 ? 'left' : x > 0.77 ? 'right' : y < 0.23 ? 'top' : y > 0.77 ? 'bottom' : 'center';
  return { node: target.dataset.innerPanel || '', location };
}
