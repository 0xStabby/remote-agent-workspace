// Deliver every transport event directly. A single React state slot can coalesce
// notifications before effects run, losing deltas or terminal turn updates.
export class WorkspaceEvents {
  private listeners = new Set<(event: any) => void>();
  emit(event: any) {
    for (const listener of this.listeners) listener(event);
  }
  subscribe(listener: (event: any) => void) {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
}
