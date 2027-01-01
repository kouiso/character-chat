#!/usr/bin/env bash
# 本番 D1 へ未適用の migration を当てる。task deploy は、ここが 0 で終わった時だけ build と配信へ進む。
set -euo pipefail

db_name="${1:?使い方: bash script/apply-d1-migration.sh <D1 のデータベース名>}"

# 戻す時の根拠になる目印は、適用の前にしか取れない（docs/d1-time-travel-restore.md）
pnpm exec wrangler d1 time-travel info "$db_name"

# 確認の問いに人が答えられるように、入出力は取り込まずにそのまま渡す
pnpm exec wrangler d1 migrations apply "$db_name" --remote

# 問いに n と答えても apply は 0 で終わるので、当たったかは一覧で確かめる
if ! list_output="$(pnpm exec wrangler d1 migrations list "$db_name" --remote 2>&1)"; then
  printf '%s\n' "$list_output"
  echo "未適用の migration を確認できませんでした。配信へ進まずに止めます。" >&2
  exit 1
fi
printf '%s\n' "$list_output"

if [[ "$list_output" != *"No migrations to apply!"* ]]; then
  echo "未適用の migration が残っています。配信へ進まずに止めます。" >&2
  exit 1
fi
