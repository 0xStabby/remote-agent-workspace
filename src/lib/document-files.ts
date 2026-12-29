import { unzipSync } from 'fflate';
export function fileType(path: string) {
  const ext = path.split('.').pop()?.toLowerCase();
  return (
    (
      {
        pdf: 'application/pdf',
        xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        zip: 'application/zip',
        csv: 'text/csv',
        md: 'text/markdown',
        markdown: 'text/markdown',
        json: 'application/json',
        png: 'image/png',
        jpg: 'image/jpeg',
        jpeg: 'image/jpeg',
        svg: 'image/svg+xml',
        webp: 'image/webp',
        gif: 'image/gif',
        html: 'text/html',
      } as Record<string, string>
    )[ext || ''] || 'text/plain'
  );
}
export function fileBytes(data: string) {
  return Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
}
export function base64(bytes: Uint8Array) {
  let text = '';
  for (let i = 0; i < bytes.length; i += 16384)
    text += String.fromCharCode(...bytes.subarray(i, i + 16384));
  return btoa(text);
}
export function zipEntries(bytes: Uint8Array) {
  const entries: { name: string; size: number }[] = [];
  let total = 0;
  unzipSync(bytes, {
    filter: (f) => {
      total += f.originalSize;
      if (entries.length >= 2000 || total > 64 * 1024 * 1024)
        throw new Error('Archive is too large to preview (2,000 entries or 64 MB expanded).');
      entries.push({ name: f.name, size: f.originalSize });
      return false;
    },
  });
  return entries.filter((e) => !e.name.endsWith('/'));
}
export function zipFile(bytes: Uint8Array, name: string) {
  const entry = zipEntries(bytes).find((e) => e.name === name);
  if (!entry) throw new Error('File not found in archive');
  if (entry.size > 16 * 1024 * 1024)
    throw new Error('Archive member exceeds the 16 MB preview limit');
  return unzipSync(bytes, { filter: (f) => f.name === name })[name];
}
export function csvRows(text: string) {
  const rows: string[][] = [];
  let row: string[] = [],
    cell = '',
    quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '"') {
      if (quoted && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else quoted = !quoted;
    } else if (!quoted && (c === ',' || c === '\n' || c === '\r')) {
      row.push(cell);
      cell = '';
      if (c !== ',') {
        rows.push(row);
        row = [];
        if (c === '\r' && text[i + 1] === '\n') i++;
      }
    } else cell += c;
  }
  if (cell || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}
