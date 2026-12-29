import type { Attachment } from './attachments';
// A one-time handoff between mounted chats; images never enter shared metadata.
export const forkDrafts = new Map<string, { text: string; images: Attachment[] }>();
