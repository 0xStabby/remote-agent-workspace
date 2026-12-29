import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, test } from 'vitest';
import Fastify from 'fastify';
import { linkPreviewRoutes } from '../server/link-previews';

test('site selection is explicit and resets alongside the plugin registries', () => {
  const cwd = mkdtempSync(join(tmpdir(), 'raw-registry-'));
  const select = (...args: string[]) =>
    execFileSync(process.execPath, [resolve('scripts/select-plugins.mjs'), ...args], {
      cwd,
      stdio: 'pipe',
    });
  try {
    for (const id of ['site', 'extra']) {
      mkdirSync(join(cwd, 'plugins', id), { recursive: true });
      for (const side of ['client', 'server'])
        writeFileSync(join(cwd, 'plugins', id, side + '.ts'), 'export default {};');
    }
    select('--site=site', 'extra');
    for (const side of ['client', 'server']) {
      const code = readFileSync(join(cwd, 'plugins', side + '.ts'), 'utf8');
      expect(code).toContain('./site/' + side);
      expect(code).toContain('./extra/' + side);
    }
    expect(() => select('--site=../site')).toThrow();
    select('--none');
    for (const side of ['client', 'server']) {
      const path = 'plugins/' + side + '.ts';
      const code = readFileSync(join(cwd, path), 'utf8');
      expect(code).toContain('={};');
      expect(code).not.toContain('selectedSite');
      expect(code).not.toContain('./extra/');
    }
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});
test('site preview misses never fall back to public fetching', async () => {
  const app = Fastify();
  let requests = 0;
  linkPreviewRoutes(
    app,
    async () => {
      requests++;
      throw Error('unexpected request');
    },
    {
      matches: (url) => url.hostname === 'directory.example.org',
      metadata: async () => null,
      image: async () => {
        throw Error('unexpected image');
      },
    },
  );
  try {
    const res = await app.inject({
      method: 'POST',
      url: '/api/link-preview',
      payload: { url: 'https://directory.example.org/' },
    });
    expect(res.json()).toEqual({ preview: null });
    expect(requests).toBe(0);
  } finally {
    await app.close();
  }
});
