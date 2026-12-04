---
name: prod-verify
description: adult-ai-chat.pages.dev の本番を、CF Access のサービストークンで AI 単独で確かめる手順。デプロイ後・PR マージ後に使う。
---

# 本番動作確認

CF Access はサービストークンで通せるので、人間のログインを待たずに確認できる。

## 前提

`.prod-verify.vars`（gitignore 済み）に `PROD_BASE_URL` `CF_ACCESS_CLIENT_ID` `CF_ACCESS_CLIENT_SECRET` `AUTH_TOKEN` がある。無ければ 1Password（vault RITMO）から作る。

## 手順

1. `pnpm verify:prod` で API 疎通を確認する（課金なし）。CF Access 通過、認証なしが 302/403、`/api/me`、`/api/characters`、画像パイプラインを見る。
2. `pnpm verify:prod:browser` で UI を確認する（課金なし）。`.work/e2e-results/browser-smoke-*.png` を開いて目視する。キャラカードが 1 件以上あり、エラー文言が無いこと。
3. 実際の会話・画像生成まで確かめるのは、明示された時だけ。`PROD_VERIFY_MODE=functional pnpm verify:prod:browser` で OpenRouter と Novita に課金が発生する。

## 失敗の目安

| 症状 | 原因 |
|---|---|
| CF Access 403 | サービストークンの期限切れ。再発行して `.prod-verify.vars` を更新 |
| `/api/me` 401 | `AUTH_TOKEN` の期限切れ |
| 画像が R2 404 | R2 binding か、保存キーと取得キーの不一致 |
| キャラ 0 件 | D1 migration の未適用 |
| playwright が起動しない | `pnpm exec playwright install chromium` |

実装は `script/verify/prod-smoke.ts` と `script/verify/browser-smoke.ts`。
