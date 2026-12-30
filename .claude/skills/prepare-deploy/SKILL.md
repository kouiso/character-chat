---
name: prepare-deploy
description: main の変更を本番（Cloudflare Pages・Workers・D1）へ出す前の確認と手順を決める。新しい D1 migration の有無、検査、デプロイ後の確認までを扱う。「デプロイして」「本番に出す」「リリース準備」と言われた時に使う。このリポジトリは main だけで、リリース PR は作らない。
---

# prepare-deploy

本番へ出す前に、何が本番に入るかを確かめて依頼者に見せる。デプロイの実行は依頼者が求めた時だけ。デプロイの定義は `Taskfile.yml` の `deploy` と `deploy:migrations`、準備の状態は `doc/cloudflare-pages-deploy-readiness.md`。

1. **対象を固定する**: `gh` には `-R kouiso/character-chat` を付ける。`git fetch origin --prune` で main を最新にする。
2. **入る変更を数える**: 前回のデプロイより後に main へ入った PR を `git log --first-parent --oneline <前回のデプロイのコミット>..origin/main` で出し、1 件 1 行で main に何が入るかを書く。前回のデプロイのコミットは Cloudflare のデプロイ履歴で確かめる。
3. **D1 migration を見る**: `pnpm exec wrangler d1 migrations list adult-ai-db --remote` で本番に未適用の `drizzle/*.sql` を挙げる。前回のデプロイより前に main へ入った分も残っていれば当たるので、git の差分では数えない。ある時は本番の D1 を書き換える。`DROP TABLE`・`DROP COLUMN`・データ消失を伴う `ALTER` は `REVIEW.md` の DB-1 のとおり、移行手順とロールバックが PR にあるか確かめる。additive migration を優先する。復旧の手順は `doc/backup-restore.md`。
4. **検査する**: `task ci`（lint と build）と `pnpm test` を main の head で通す。失敗したまま出さない。
5. **出す**: `task deploy` は migration の適用・build・Pages への反映まで 1 回で行う。依頼者の許可を得てから実行する。本番の実決済を動かす操作はしない。
6. **出した後**: skill `prod-verify` で本番を確かめ、結果を報告する。
7. **返す物**: 入る変更の件数と要約、新しい migration の有無、適用の前に出た bookmark（戻す時の根拠になる）、検査の結果、デプロイの実行有無。
