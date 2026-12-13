# D1 / R2 Backup & Restore Runbook

## D1 Backup

### Manual Export

```bash
# Export full D1 schema + data to local SQL file
pnpm exec wrangler d1 export DB --remote --output ./backup-$(date +%Y%m%d).sql
```

### Restore to Scratch DB (Disaster Recovery Drill)

This drill requires live Cloudflare credentials. Run it manually once per quarter after a backup artifact is available.

```bash
# 1. Create scratch DB for the drill
pnpm exec wrangler d1 create adult-ai-db-restore-drill

# 2. Import backup file into the scratch DB
# Current project Wrangler exposes restore via execute --file.
pnpm exec wrangler d1 execute adult-ai-db-restore-drill --remote --file ./backup-YYYYMMDD.sql --yes

# If a future Wrangler version exposes d1 import, use this equivalent restore command instead:
pnpm exec wrangler d1 import adult-ai-db-restore-drill --remote ./backup-YYYYMMDD.sql

# 3. Verify table list and row counts against production
pnpm exec wrangler d1 execute DB --remote \
  --command "SELECT name FROM sqlite_master WHERE type='table' ORDER BY name;"

pnpm exec wrangler d1 execute adult-ai-db-restore-drill --remote \
  --command "SELECT name FROM sqlite_master WHERE type='table' ORDER BY name;"

pnpm exec wrangler d1 execute DB --remote \
  --command "SELECT COUNT(*) AS cnt FROM message;"

pnpm exec wrangler d1 execute adult-ai-db-restore-drill --remote \
  --command "SELECT COUNT(*) AS cnt FROM message;"

# 4. Delete scratch DB when done
pnpm exec wrangler d1 delete adult-ai-db-restore-drill --skip-confirmation
```

### Restore Production (EMERGENCY ONLY)

Only run this if production D1 is corrupted or deleted. Confirm the backup date and keep the backup file read-only.

```bash
# Current project Wrangler restore path
pnpm exec wrangler d1 execute DB --remote --file ./backup-YYYYMMDD.sql --yes

# If a future Wrangler version exposes d1 import, use this equivalent restore command instead:
pnpm exec wrangler d1 import DB --remote ./backup-YYYYMMDD.sql
```

## D1 Time Travel での復旧

migration の apply ワークフローは apply の直前に `wrangler d1 time-travel info adult-ai-db` を実行する。この命令は現在の bookmark をログへ残す。GitHub Actions の shell は失敗した命令で step を止めるので bookmark を取れない時は apply へ進まない。Time Travel の bookmark は Free plan で 7 日、Paid plan で 30 日の範囲だけ使える（[Cloudflare D1 Time Travel](https://developers.cloudflare.com/d1/reference/time-travel/)）。

migration で壊れた時に bookmark へ戻す手順:

1. 先に今のデータを export する。Time Travel で戻すと bookmark より後に入った会話も消えるため戻す前の状態を必ず残す。export には本番の会話が入るので git へ入らない `.work/backups/` へ置く。

   ```bash
   mkdir -p .work/backups
   pnpm exec wrangler d1 export adult-ai-db --remote --output ".work/backups/d1-before-time-travel-$(date +%Y%m%d-%H%M%S).sql"
   ```

2. migration workflow のログに出た bookmark へ戻す。対象の DB を上書きする破壊的操作である。bookmark が apply 前の物であることと直前の export ができたことを確かめてから進める。

   ```bash
   BOOKMARK="<apply前のbookmark>"
   pnpm exec wrangler d1 time-travel restore adult-ai-db --bookmark="$BOOKMARK"
   ```

   restore は確認の入力を求める。出力には undo に使える bookmark も出る。誤って戻した時はその bookmark を残して復旧の判断へ使う。

3. 消えた会話は原則として自動で戻さない。直前の export から bookmark 以後に入った行だけを切り出して戻すかを判断する。export 全体をそのまま restore 後の DB へ流し込んではいけない。壊れた migration 後の schema/data まで戻してしまい Time Travel で戻した意味が無くなるためだ。会話の再適用が要る時は export を読み会話と関連行だけを別 SQL へ切り出して本番適用前に内容を確認する。

## R2 Lifecycle Policy

`adult-ai-images` bucket currently has no lifecycle policy. Images are stored at `images/{uuid}.{ext}`.

### Orphan Image Cleanup

Images are considered orphaned if:

- Not referenced in any `message` row's `image_metadata` column
- Older than 90 days

To estimate recently referenced images before changing lifecycle rules:

```bash
pnpm exec wrangler d1 execute DB --remote \
  --command "SELECT COUNT(*) FROM message WHERE image_metadata IS NOT NULL AND created_at > (strftime('%s','now') - 7776000) * 1000;"
```

R2 Object Lifecycle: Set via Cloudflare dashboard -> R2 -> adult-ai-images -> Settings -> Lifecycle Rules.

Recommended policy:

- Delete objects with prefix `images/`
- Delete objects older than 180 days
- Keep the 180-day window because images older than 6 months are not expected to be accessed

## Quarterly Drill Schedule

Run every 3 months: export D1, create scratch DB, import latest backup, verify counts, delete scratch DB.

Automation: `.github/workflows/backup-d1.yml` exports on the 1st of January, April, July, and October at 02:00 UTC. The successful restore test is intentionally manual because it requires live Cloudflare credentials and a scratch database created for the drill.
