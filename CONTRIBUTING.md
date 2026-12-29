# Development guide

Use a disposable configuration and synthetic projects. Keep live deployment scripts, host inventories, credentials and screenshots of personal sessions outside the repository.

- Browser code lives in `src/`. The Fastify API and SSH adapter live in `server/`.
- Attach only to existing daemons. Preserve explicit session permissions and never replay uncertain writes.
- Put optional integrations behind explicit configuration. Validate API payloads on the server.
- Match changes with tests. Run the checks below, including Firefox for browser changes. Use fresh temporary data for authentication tests.
- Before sharing changes, inspect the staged filenames and diff. Omit private hostnames, personal data and generated browser reports.

For the plugin-free distribution, run `scripts/verify.sh` in a clean Git checkout after installing Firefox. It checks the Git index for accidental local files, common credential patterns and plugin entries, then installs, typechecks, tests and builds. Review the actual diff as well. Pattern matching cannot identify all sensitive information.

## Development

```sh
pnpm typecheck
pnpm test
pnpm build
node scripts/smoke.mjs
pnpm exec playwright install firefox
pnpm test:e2e --workers=1
```

`pnpm dev` watches the backend. Rebuild after frontend changes. Browser tests start a disposable local service on port 4319 and use synthetic sessions. Video tests require FFmpeg and ffprobe.

## Before committing

Run `pnpm install` in a Git checkout to enable the pre-commit hook. If you already manage Git hooks, call `.githooks/pre-commit` from your existing hook. The hook checks a temporary copy of the full Git index with Prettier and ESLint. Formatting violations, lint errors and warnings block the commit. The hook never rewrites or stages files.

Run `pnpm format` and `pnpm lint:fix` to apply fixes to working files. Review and stage your changes before retrying. For read-only checks use `pnpm format:check` and `pnpm lint`. Generated protocol files, plugin registries and the lockfile are excluded from formatting.
