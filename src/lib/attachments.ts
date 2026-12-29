export const MAX_IMAGE_BYTES = 20 * 1024 * 1024;
export const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];
export type Attachment = { id: string; name: string; url: string; size: number };
export function readAttachment(file: File): Promise<Attachment> {
  if (!IMAGE_TYPES.includes(file.type))
    return Promise.reject(new Error('Choose PNG, JPEG, WebP or GIF images.'));
  if (!file.size || file.size > MAX_IMAGE_BYTES)
    return Promise.reject(new Error('Images must be nonempty and total 20 MB or less.'));
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Could not read image. Try attaching it again.'));
    reader.onload = () =>
      resolve({
        id: crypto.randomUUID(),
        name: file.name || 'Pasted image',
        url: String(reader.result),
        size: file.size,
      });
    reader.readAsDataURL(file);
  });
}

// Read file handles synchronously while the clipboard event still owns them.
export function pastedFiles(data: DataTransfer | null) {
  const files = Array.from(data?.files || []);
  if (files.length) return files;
  return Array.from(data?.items || []).flatMap((item) => {
    const file = item.kind === 'file' ? item.getAsFile() : null;
    return file ? [file] : [];
  });
}
