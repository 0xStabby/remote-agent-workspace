import { defineConfig } from '@playwright/test';
export default defineConfig({
  testDir: '.',
  retries: 0,
  testIgnore: ['**/.raw-check-*/**'],
  testMatch: ['tests/browser/**/*.spec.ts', 'plugins/*/*.spec.ts'],
  use: { baseURL: 'http://127.0.0.1:4319' },
  projects: [{ name: 'firefox', use: { browserName: 'firefox' } }],
  webServer: {
    command: 'pnpm exec tsx scripts/browser-fixture.ts',
    url: 'http://127.0.0.1:4319/healthz',
    reuseExistingServer: false,
  },
  reporter: 'list',
});
