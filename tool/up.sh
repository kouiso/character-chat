#!/usr/bin/env bash
# 使い方: up.sh <worktree> <port>  … その worktree の v2 を偽モデルで起動（DB は worktree の .wrangler）。log は scratchpad/log/<port>.log
set -euo pipefail
W=$1; P=$2; S=/tmp/claude-0/s/062258348025/scratchpad; mkdir -p $S/log
export WRANGLER_SEND_METRICS=false CI=true NODE_OPTIONS=--experimental-sqlite
[ -d "$W/node_modules" ] || (cd "$W" && pnpm install --frozen-lockfile --prefer-offline >/dev/null)
[ -f "$W/apps/v2/.dev.vars" ] || printf 'APP_ENV=test\nV2_FAKE_MODEL=1\nV2_TEST_FAULT=none\n' > "$W/apps/v2/.dev.vars"
[ -d "$W/.wrangler" ] || cp -r $S/wrangler-template "$W/.wrangler"
cd "$W/apps/v2"
pnpm exec wrangler d1 migrations apply adult-ai-db --local --persist-to ../../.wrangler/state >$S/log/$P.migrate.log 2>&1
pnpm seed:local >/dev/null 2>&1
nohup pnpm exec vite dev --port $P --host 127.0.0.1 --strictPort >$S/log/$P.log 2>&1 &
echo $! > $S/log/$P.pid
for i in $(seq 90); do curl -sf -m 2 http://127.0.0.1:$P/api/health && exit 0; sleep 1; done; tail -30 $S/log/$P.log; exit 1
