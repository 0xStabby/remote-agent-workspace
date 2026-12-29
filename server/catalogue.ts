import { readFile } from 'node:fs/promises';
import { z } from 'zod';
const entries = z.array(
  z
    .object({
      name: z.string(),
      status: z.string(),
      url: z.string().url().optional(),
      notes: z.string().optional(),
      state: z.string().optional(),
      vmid: z.number().optional(),
      tags: z.array(z.string()).optional(),
      artworkType: z.string().optional(),
    })
    .passthrough(),
);
export class Catalogue {
  private data: z.infer<typeof entries> = [];
  private updatedAt: number | null = null;
  private error: string | null = null;
  constructor(private file?: string) {}
  async refresh() {
    if (!this.file) return this.snapshot();
    try {
      this.data = entries.parse(JSON.parse(await readFile(this.file, 'utf8')));
      this.updatedAt = Date.now();
      this.error = null;
    } catch {
      this.error = 'Service catalogue unavailable; showing last successful inventory';
    }
    return this.snapshot();
  }
  snapshot() {
    return {
      entries: this.data,
      updatedAt: this.updatedAt,
      stale: !!this.error,
      error: this.error,
    };
  }
  previewUrls() {
    return this.data
      .filter(
        (x) =>
          x.status === 'ready' &&
          x.url &&
          new URL(x.url).protocol === 'https:' &&
          !new URL(x.url).username &&
          !new URL(x.url).password,
      )
      .map((x) => x.url!);
  }
}
