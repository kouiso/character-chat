---
name: clear-history
description: 会話の履歴と、キャラが学習した内容（記憶・要約）を D1 から手で消す。持ち主が /clear-history と打った時だけ使う手動専用のコマンドで、会話の流れから自動で呼ばない。キャラの設定・版・見た目・画像・衣装・資料は消さない。
argument-hint: "<local|stg|prod> [--all | --user <user_id> | --character <character_id>] [--what history|learning|all]"
disable-model-invocation: true
---

# 会話の履歴と学習した内容を消す

定期的に手で掃除するためのコマンド。消す処理は `script/clear-history.ts`（`pnpm db:clear-history`）が持ち、この skill はその呼び方と確認の段取りを決める。

**一番大事な約束: キャラのデータは消さない。** 消すのは会話と学習の表の行だけで、表の DROP や作り直しはしない。スクリプトは消す前後でキャラの表の件数を数え、1 件でもずれたら失敗として止まる。

**消えずに残る物（知った上で使う）:**

- 旧アプリ（v1）の `conversation.rolling_summary`（会話の行の中の要約列）。行ごと消す `history` / `all` なら消えるが、`learning` では残る。列だけ空にするのは UPDATE になり、DELETE しか通さん柵とぶつかるので扱わない（v1 は凍結済み）。
- 手で書いた人物像（`v2_user_settings.user_persona`）。利用者の設定なので触らない。
- おぼえた好みの「よく選ぶ札」の数え始めと「最初に戻す」の区切り。`v2_learned_preference` の行ごと消えるので、残った会話やとっておいた子から札が数え直されて戻る事がある。
- Durable Object の中身。`ChatRoom` は送信の受付控え（送った文を含む）、`ProactiveScheduler` は話しかけの予定を持つ。どちらも生成の材料にはしない（返事は D1 の履歴と記憶から作る）ので学習ではないが、CLI からは消せない。
- R2 の画像・動画（会話中に生成した物）。D1 の行だけ消す。

## 引数

| 引数 | 値 | 意味 |
| --- | --- | --- |
| `--env` | `local` / `stg` / `prod` | `local` = 手元の miniflare（`.wrangler/state`）、`stg` = `character-chat-v2-staging`、`prod` = 本番 `adult-ai-db` |
| 範囲 | `--all` / `--user <id>` / `--character <id>` | どれか必須。`--user` と `--character` は併用でき、両方に当たる行だけになる。書き忘れで全部消えんよう、全部は `--all` で明示する |
| `--what` | `history` / `learning` / `all`（既定 `all`） | 下の表を参照 |
| `--execute` | なし | これが無い限り dry-run（件数を出すだけ） |
| `--confirm <env>` | `--env` と同じ名前 | 環境の取り違え防止。違えば消さずに止まる |

`--what` の違い:

- `learning`: 記憶・要約・抽出ジョブ・おぼえた好みだけ消す。会話の本文は残るので、続きから話せるが、キャラは覚えた事を忘れる。旧アプリ（v1）の `conversation.rolling_summary` は会話の行の中の列なので、行を消さん限り残る（v1 は凍結済み）。
- `history`: 会話そのものを消す。会話にぶら下がる記憶・要約は外部キーで残せんので一緒に消える。会話に紐づかん旧 `memory_note`（出どころの無い手書きメモ）だけは残る。
- `all`: 両方。

キャラ単位（`--character`）では、複数キャラが同じ場にいるグループ会話の表（場・メンバー・発言）と、キャラの列を持たん `streaming_chunk` は消さない（dry-run に「対象外」と出る）。ただし `--what learning` か `all` なら、グループの場で**そのキャラが覚えた事**（`v2_group_memory` の、そのキャラの行）は学習として消す。場と他のキャラの記憶は残る。おぼえた好み（`v2_learned_preference`）は利用者ごとの行なので、キャラ単位では消さない。

## 手順

0. アプリで話していない時に流す。dry-run で了承を得た後に会話や記憶が増えると、同じ範囲に入る分は一緒に消え、増えた記憶の Vectorize ベクトルは残る（スクリプトは書き込みを止められない）。
1. 引数を決める。持ち主の指定が足りなければ聞く。環境が `prod` なら特に、範囲と `--what` を言葉で確かめる。user_id やキャラ id が分からなければ、dry-run の前に読み取りの SELECT で探す（例: `npx wrangler d1 execute adult-ai-db -c apps/v2/wrangler.jsonc --env rag --remote --command "SELECT id, name FROM character"`）。
2. dry-run を流し、出力をそのまま持ち主に見せる。

   ```bash
   pnpm db:clear-history --env prod --character <id> --what learning
   ```

   「消える行」の件数と「消さない」側（user・character とその子の表）の件数が出る。
3. 持ち主に「この件数を消してよいか」を聞き、はっきり了承を得るまで次へ進まない。了承は毎回取る（前回の了承は使わない）。
4. 了承を得たら同じ引数に `--execute --confirm <env>` を足して流す。

   ```bash
   pnpm db:clear-history --env prod --character <id> --what learning --execute --confirm prod
   ```

   スクリプトは次の順に動く。
   - 消す前に D1 全体の控えを `.work/backups/clear-history/<env>-<時刻>/` に取る。`stg` と `prod` は `wrangler d1 export --remote` で `d1-full.sql`、`local` は miniflare の D1 の置き場（`.wrangler/state/v3/d1`）を `local-d1/` へ写す（`d1 export --local` は `--persist-to` を受け付けず、別の空の DB を書き出すため）。控えが取れなければ止まる。
   - 消す記憶の Vectorize ベクトル id を控えの置き場へ書き出す。
   - 会話・学習の表の行だけを DELETE する（`assertDeleteSqlSafe` が DELETE 以外と、キャラの表に触る文を弾く）。
   - 消した後にキャラの表の件数を数え直し、前と違えば失敗として止まる（終了コード 1）。消し残りがあっても止まる。
   - D1 が通ったら、Vectorize（prod は `adult-ai-v2-memory`、stg は `character-chat-v2-staging`）から同じ記憶のベクトルを消す。
5. 結果（消した件数、控えの置き場、失敗ならどの表がずれたか）を持ち主に報告する。

## 失敗した時

- キャラの件数がずれた: すぐ持ち主に知らせる。控え `d1-full.sql`（local は `local-d1/` を `.wrangler/state/v3/d1` へ戻す）から戻せる（`wrangler d1 execute <db> --remote --file <控え>` は既存の表とぶつかるので、戻し方は持ち主と決める）。
- 「D1 の DELETE は流し済み。Vectorize は未実行」と出た: 同じコマンドの再実行では直らない（行が消えとるのでベクトル id を作り直せん）。出力の「次の手順」に従う。消した後の件数が取れんかった・突き合わせが合わんかった時は、まず dry-run で D1 の件数を見直し、キャラ側がずれていれば控えから戻すか持ち主と決め、合っていれば `vector-ids.txt` の id でベクトルを消す。
- Vectorize の削除だけ落ちた: D1 は消え済み。控えの `vector-ids.txt` の id で `npx wrangler vectorize delete-vectors <index> -c apps/v2/wrangler.jsonc --env <rag|staging> --ids ...` をやり直す。

## 消す表と消さない表

消す（会話の履歴）: `v2_conversation` `v2_message` `v2_chunk` `v2_generation` `v2_ledger` `v2_message_mark` `v2_image_generation` `v2_video_generation` `v2_group` `v2_group_member` `v2_group_message` `conversation` `message` `message_feedback` `scene_bookmark` `comic` `conversation_share` `conversation_scene_state` `conversation_scene_body_fluid` `quality_report_dedup` `chat_group` `group_message` `streaming_chunk`

消す（学習した内容）: `v2_memory` `v2_memory_source` `v2_memory_job` `v2_memory_use` `v2_memory_tombstone` `v2_generation_memory` `v2_summary` `v2_group_memory` `v2_learned_preference` `memory_note`、および Vectorize の記憶ベクトル

消さない（前後で件数を突き合わせる）: `user` `character` `character_version` `character_revision` `character_visual` `character_distinctive_mark` `character_default_outfit_tag` `character_undress_progression` `character_sub_image` `character_scene_default` `wardrobe_outfit` `wardrobe_outfit_tag` `wardrobe_outfit_occasion` `v2_character_publish` `v2_character_voice` `v2_character_keep` `v2_character_preference` `v2_character_document` `v2_character_document_chunk` `v2_lore_entry` `rag_chunk`

触らない（消さないが件数も見ない）: 利用量（`usage_log` `request_counter` 等）、利用者の設定（`v2_user_settings`）、ストーリー・クリップ・公開棚、移行台帳 `v2_legacy_import`、プロンプト評価（`prompt_variant` `quality_measurement`）、R2 の画像。

表の一覧の正本は `script/clear-history.ts` の `CLEARABLE_TABLES` と `PROTECTED_TABLES`。表を足す migration を書いたら、どちらに入るかをここと合わせて決める。
