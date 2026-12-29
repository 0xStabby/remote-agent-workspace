#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
node scripts/check-distribution.mjs
pnpm install --frozen-lockfile
pnpm format:check
pnpm lint
pnpm typecheck
pnpm test --minWorkers=1 --maxWorkers=1
pnpm build
node scripts/smoke.mjs
pnpm test:e2e --workers=1
