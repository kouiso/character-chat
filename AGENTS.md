# character-chat

AI キャラクターチャット＆画像生成 PWA。Cloudflare Pages + Hono バックエンド構成。

- 本番: https://adult-ai-chat.pages.dev（ステージングなし。Cloudflare Pages の preview deployment が代わり）
- 目的: 月額課金のサービスにお金をかけず、自分用のキャラクターチャットを自分で作る。まず自分で使い、良ければ商用化する。エロの質が存在理由で、設定に無い検閲やフィルタは足さない（`.claude/rules/no-injected-ai-filter.md`）。
- v1（ルート app）は凍結（2026-11-16）。`src/` と `functions/` に新規機能を足さない。共有の静的資産と障害修正だけ触ってよい。新しい作業は v2（`apps/v2`、character-chat.kouiso.workers.dev）で行う。

## 技術スタック

React 19 + TypeScript + Vite 8、Tailwind CSS v4 + shadcn/ui、Zustand、Dexie、Vercel AI SDK + OpenRouter、Hono（Cloudflare Pages Functions）、Cloudflare D1 + Drizzle ORM、pnpm。

## コマンド

```bash
pnpm install
pnpm dev             # Vite 開発サーバー
pnpm dev:worker      # Cloudflare Pages ローカル開発
pnpm build           # tsc -b && vite build
pnpm lint            # oxlint + oxfmt
pnpm test            # Vitest
task setup           # 一括セットアップ
task ci              # CI チェック（lint + build）
task deploy          # デプロイ（D1 migration 自動適用ゲートあり）
```

さくら台本ドッグフードは `script/verify/run-sakura-dogfood.sh [--run N]`。bench 実行から HTML レポートまで通る。`.dev.vars` の `OPENROUTER_API_KEY` を読み、未設定なら課金 API を叩かず中断する。結果は `.work/report/`。

## Codex Cloud コンテナ

外部ネットワーク・実 API・実課金を使わない自己完結セットアップ。詳細は `.codex/README.md`。

```bash
bash .codex/setup.sh          # 依存 + ローカル D1(miniflare) + migration + 最小 seed + placeholder secret
node .codex/mock-server.mjs   # 外部 LLM/画像 API のモック
```

- `codex cloud exec --env <ENV_ID> "<task>"` でクラウドへ委譲できる。ENV_ID は公開リポジトリへ書かない。
- placeholder secret は `.codex/dev-vars.example` から `.dev.vars`（gitignore 済み）へ入れる。既存の本物は上書きしない。

## DB マイグレーション

- スキーマ変更は `pnpm db:generate`（drizzle-kit）で生成し、D1 が未対応の箇所だけ手当てする。全面手書きの migration は禁止。
- 破壊的変更（`DROP TABLE` `DROP COLUMN`）は additive migration を優先する。詳細は `REVIEW.md` の DB。

## 画像生成

Novita API 直、モデルは固定。codex 経由や macmini `$imagegen` は使わない。条件は skill `image-prompt-ssot`、手順は `/add-char-photo`。

## 規約

- ディレクトリ名は英語小文字単数形のケバブケース。ファイル名も英語の単数形にする。`.ts`・`.tsx` のケバブケースは oxlint が止める。oxlint が見ない所（`script/`、`.mjs`、`.cjs`、ほかの拡張子）も同じ形に揃える（例: `chat-input.tsx`）。
- コメントは日本語で「なぜ」だけ書く。
- 例外: `apps/v2/android` と `apps/v2/ios` の Capacitor・Gradle・Xcode の生成物（`variables.gradle`、`AppDelegate.swift`、テンプレートの英語コメントなど）は、名前と生成されたコメントを生成されたままにする。名前を変えたりテンプレートを書き直したりすると `cap sync` や Capacitor の更新で壊れるか上書きされるため。設定の値を意図して変えるのはよい（例: `AndroidManifest.xml` の `allowBackup`）。その時は理由を日本語で書き添える。自分で書き足すネイティブのコードとファイルにも上の 2 つを当てる。ただし言語やプラットフォームが名前の形を決めるもの（Java・Kotlin・Swift のクラスと同じ名前のファイル、ハイフンを使えない Android の資源）はその決まりに従う。
- アダルト内容や秘匿情報を含む課題は GitHub Issue に書かず、Linear（RIT-）に書く。

## 共通 skill の読み替え

- レビューの**手順**: `.claude/skills/code-review/SKILL.md`（ドメインの**規則**の正本は `REVIEW.md` のまま）
- 手元の検査: `task ci:fast`
- PR の base: `main`
- `pr-self-comment` は、社内の共通の手順の写し。ここでは直さない

## レビュー

- ドメインのレビュー規則は `REVIEW.md` が唯一の正本（CodeRabbit も同じファイルを読む）。
- マージ前のレビューは Devin Review を通す。公開リポジトリなので Codex の敵対レビューは使わない。
