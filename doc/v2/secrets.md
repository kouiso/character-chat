# v2 の secret の入れ方・入れ替え手順（SBI-01-3 / RIT-61）

2026-10-28（11-02 に main の記憶処理と合わせて改訂）。対象は Worker `character-chat`（本番、`wrangler.jsonc` の `env.rag`）と
`character-chat-staging`（試し用、`env.staging`）。`wrangler.jsonc` の top-level は手元用で、出す先ではない。
資格情報は Cloudflare の secret と手元の `.dev.vars` だけに置く。repo・PR 本文・
ログ・ビルド成果物へは書かん。

## 入口の認証

ログインは Worker の前段の Cloudflare Access（Google ログイン）が担い、アプリ自身は認証を持たない（#461）。
本番 `character-chat` と `character-chat-staging` はそれぞれ別の Access アプリで守る。誰を通すかは
Access のポリシーで決め、repo には書かん。手元（`pnpm dev`）には Access が無いので、そのまま開ける。
staging を外から叩く確かめ script は、Access のサービストークン（`CF_ACCESS_CLIENT_ID` /
`CF_ACCESS_CLIENT_SECRET`）を環境変数で渡す。

## 必要な secret

| 名前 | 用途 | 無い時の挙動 |
|---|---|---|
| `OPENROUTER_API_KEY` | 返事生成のモデル呼び出し | チャット送信が 503 |
| `SLACK_ERROR_WEBHOOK_URL` | 失敗の知らせの送り先（Slack 受け口） | 知らせは送られず記録だけ残る。訓練 API は 503 |

`wrangler.jsonc` の `secrets.required` に同名を宣言してあるので、未設定のままでは
`wrangler deploy` が止まる（出した後に開く状態にはならん）。`secrets.required` は
`env` へ継承されんので、`env.rag` と `env.staging` の両方に同じ一覧を書いてある。

`SLACK_ERROR_WEBHOOK_URL` の値は、記録・知らせ・チケットのどこにも出さん（RIT-66 NFR-4）。
知らせの経路が生きているかは `POST /api/admin/failure-drill` で確かめる。

モデルの接続先を Cloudflare AI Gateway に変えた時（`V2_OPENROUTER_BASE_URL` のホストが
`gateway.ai.cloudflare.com`）、コード側が全要求に `cf-aig-collect-log-payload: false` を
付けるので本文は Gateway の記録に残らん。Gateway 側の記録保存を切る設定の確認は
RIT-100 の受け入れで行う。

## 出す（本番・staging）

```sh
cd apps/v2
pnpm run deploy       # 本番 character-chat = env.rag（`pnpm deploy` は pnpm 自身の別コマンドなので run を付ける）
pnpm run deploy:staging   # 試し用 character-chat-staging
# 中身を確かめるだけなら deploy:dry-run / deploy:staging:dry-run
```

`wrangler deploy` を直接打たん。Cloudflare の vite プラグインはビルド時の `CLOUDFLARE_ENV` で
設定を平らにして `dist/server/wrangler.json` へ焼き、`wrangler deploy` はそちらを読む。
普通の `vite build` の後に `wrangler deploy --env staging` を打つと、焼かれた**ビルド時の設定のまま**
出てしまう（2026-10-31 に dry-run で実測）。top-level は Cloudflare に実体の無いローカル用 D1 を指すので
束ね解決で止まるが、頼りにせん。`CLOUDFLARE_ENV` を付けたビルドの後に別の `--env` を打った時は wrangler 自身が止める。
上の script は環境を合わせてビルドし直し、`script/assert-built-env.mjs` で
「wrangler がこれから読む設定」の名前・D1・R2・Vectorize・Queue・`APP_ENV`・必須 secret が
頼んだ環境と一致する時だけ deploy へ進む。食い違えば何も出さずに止まる。

## 入れる（初回・環境ごとに 1 回）

```sh
cd apps/v2
pnpm exec wrangler secret put OPENROUTER_API_KEY --env rag   # 値を貼る（履歴に残さんためプロンプトで）
# staging は --env staging を付ける
pnpm exec wrangler secret put OPENROUTER_API_KEY --env staging
```

`wrangler secret put` はビルド済みの設定へ転送されず `wrangler.jsonc` を読むので、
`--env rag` / `--env staging` がそのまま効く（deploy とは違う）。

## 手元で動かす（秘密は repo に置かん）

`apps/v2/.dev.vars`（git の無視対象、初回 0600 で作る）に同じ名前で書く:

```sh
OPENROUTER_API_KEY=<実機でモデルを呼ぶ時だけ>
APP_ENV=test
V2_FAKE_MODEL=1
```

`APP_ENV=test` と `V2_FAKE_MODEL=1` の両方がある時だけ固定モデルが返る
（実キーを呼ばん検証は `verify:ci` / `verify:runtime` がこの形で回す）。

手元の top-level は AI・Vectorize・記憶の Queue を束ねず、`V2_RAG_ENABLED=0` で動く。
`CLOUDFLARE_ENV=rag` / `staging` で `vite dev` や `vite preview` を起こしても、Workers AI と Vectorize は
Cloudflare の本物へつながん（`remoteBindings` は既定で無効。build と deploy には影響しない）。
本物で試す時だけ、`wrangler login` 済みの端末で、シェルに `V2_REMOTE_BINDINGS=1` を付けて起動する（`.env` に書いても効かん）。

## 入れ替える（漏れた・定期交換）

1. `wrangler secret put <名前>` で新しい値を入れる。Workers の secret は即時反映。
2. 別端末から旧資格情報で `curl -u 旧ユーザー:旧パス https://<worker URL>/` を叩き、
   **401・本文 0 バイト**を確認する。新しい値で 200 が返ることも確認。
3. BASIC 認証のユーザー名・パスワードはセットで替える（片方だけ残すと当て勘の手がかりになる）。

## 検査（CI と同じものを手元でも回せる）

```sh
pnpm --filter @v2/app secrets:check
```

- `.dev.vars*`・`.prod-verify.vars` が `.gitignore` の無視ルールで commit 不能であること
- 追跡ファイル・ビルド成果物（`apps/v2/dist`・`apps/v2/.output`・`dist`）に
  鍵らしき文字列（`sk-or-v1-`、Slack/GitHub/Google の鍵、秘密鍵ブロック、
  プレースホルダでない `*_KEY=値` など）が無いこと

わざと `.dev.vars` を `git add` しても `git check-ignore` が無視を返すので
ステージングに乗らん（乗った場合はこのスクリプトが検出して止める）。

## 資源の初回準備（deploy 前に 1 回だけ）

`wrangler.jsonc` が束ねるうち、2026-11-02 時点でアカウントに未作成のもの（本番の Vectorize・Queue、
staging の Queue）。staging の D1・R2・Vectorize（`character-chat-v2-staging`）は作成済み:

```sh
# 本番（env.rag）
pnpm exec wrangler vectorize create adult-ai-v2-memory --dimensions=1024 --metric=cosine
pnpm exec wrangler vectorize create-metadata-index adult-ai-v2-memory --property-name=kind --type=string
pnpm exec wrangler vectorize create-metadata-index adult-ai-v2-memory --property-name=conversation_id --type=string
pnpm exec wrangler queues create adult-ai-v2-memory
# staging（env.staging）
pnpm exec wrangler vectorize create-metadata-index character-chat-v2-staging --property-name=kind --type=string
pnpm exec wrangler vectorize create-metadata-index character-chat-v2-staging --property-name=conversation_id --type=string
pnpm exec wrangler queues create adult-ai-v2-memory-staging
```

metadata index は記憶の検索が `kind` と `conversation_id` で絞るのに要る（[memory-rag.md](./memory-rag.md)）。
未作成のまま `wrangler deploy` すると束ね解決で止まるので、開いた状態にはならん。

### 資源の有無の確かめ（RIT-74）

上の資源（検索箱・2 つの metadata index・Queue）が env ごとに在るかを読むだけの手順。
要る鍵は `CLOUDFLARE_API_TOKEN` と `CLOUDFLARE_ACCOUNT_ID`（読むだけ。資源は作らん）:

```sh
pnpm exec tsx apps/v2/script/check-memory-resources.ts --env staging
pnpm exec tsx apps/v2/script/check-memory-resources.ts --env rag
```

出力は資源ごとの有無の表。検索箱にベクトルが在るのに metadata index が無い時は、
metadata index を作った後に `POST /api/admin/memory-reindex {"mode":"all"}` の
入れ直しが要る事を出す（metadata index は作成前に upsert されたベクトルに効かんため）。

## やってはいけん

- secret の値を issue・PR・commit・ログ・`wrangler.jsonc` の `vars` に書く
- 本番 secret を `.dev.vars` にコピペして手元から実モデルを叩く（必要時は別の試し用キー）
- `wrangler secret put` の引数に値を直接書く（シェル履歴に残る）
