# REVIEW.md

レビューの正本。CodeRabbit と Claude が同じファイルを読む。指摘にはルール ID（例: IMG-1）を付ける。このファイルはドメインの規則を持つ。一般のレビュー基準（SOLID・SSOT・YAGNI・テストの足し方など）は skill `code-review` にある。

## IMG 画像生成

- IMG-1 [MUST] `climax` / `afterglow` のプロンプトで、`cum` `facial` `hair_with_cum` `covered_in_cum` などの体液付着タグを positive に置かない。negative へ移し、重複を除く。翻訳由来で浮いた `cum` も混ぜない。climax で許可するのは `internal` だけ。
- IMG-2 [MUST] img2img の基底は `ord = 0` ではなく、最新（highest-ord）のサブ画像にする。
- IMG-3 [MUST] 肌色・体型のプロンプトには英語 SD タグの anchor を入れる。
- IMG-4 [suggestion] サブ画像を INSERT する前に pHash の近似重複を弾く。

## CHAT 会話の質

- CHAT-1 [MUST] `climax` では `erotic` より強い段階的な指示を与える。continuation guard を消さない。
- CHAT-2 [MUST] retry の context に `【指示】` ブロックや `<instruction>` をそのまま積まない。sanitize を通す。
- CHAT-3 [MUST] クライアントが送る `scenePhase` をバックエンドが無検証で昇格させない。昇格はバックエンドだけで判断する。
- CHAT-4 [MUST] `*_LONGFORM_HINT`（EROTIC / CLIMAX / INTIMATE / AFTERGLOW）に具体的な文字数目標を書かない。文字数の正本は `lengthDirective`（`RESPONSE_LENGTH_PRESETS`）一本。hint との同時有効化は意図した併用で、禁じるのは hint 側へ競合する数値を足すことだけ。
- CHAT-5 [MUST] very_long の指示に、段落数・文数・段落あたり字数のノルマを入れない。何を書くかを与えずに量だけ求めると、モデルは小道具で水増しし、同じ文を繰り返す。量の下限は `lengthDirective` 本体とユーザー発言末尾の差し込みだけに置く。何を書くかは `buildPhaseBeatSheet` がキャラの【キャラクター性的特徴】から出す。`functions/api/__tests__/very-long-no-quota-directive.test.ts` が数量そのものを検出する。
- CHAT-6 [MUST] 生成会話を「合格」「抜ける」と評価する時は、90 点未満を合格にしない。点数の前に次の減点軸を点検し、減点理由を明示する。(1) AI 臭い定型句 (2) 喘ぎや台詞が定型でキャラの一貫性が無い (3) climax が erotic と同程度でエスカレーション不足 (4) telling 過多で五感の showing 不足 (5) `responseLength` に対して短い (6) 反復・使い回し (7) 解剖学的な曖昧さや不整合 (8) 相手視点への語りかけや没入が無い。e2e のユーザー側の台詞も定型にせず、実在の人間の口語と具体性にする。

## DB

- DB-1 [MUST] `drizzle/` の `DROP TABLE` / `DROP COLUMN` / データ消失を伴う `ALTER` は、移行手順とロールバックを PR に書く。additive migration（新テーブルへコピー、切替、旧を deprecated）を優先する。
- DB-2 [MUST] migration だけで、同じ PR に writer（書き込みコード）が無いものは scaffolding。作るか、scaffolding と明示して issue 番号を書く。
- DB-3 [MUST] greeting・feedback・キャラ設定など永続化するデータは D1 を正とし、IndexedDB（Dexie）はキャッシュにする。

## SSE ストリーミング

- SSE-1 [MUST] handler だけ、または emitter だけ（片側配線）は scaffolding。同じ PR に両方入れるか、scaffolding と明示して issue 番号を書く。
- SSE-2 [MUST] badge など表示文言を変えたら、同じ PR で Vitest のテストを直す。

## PHIL 製品の方針

- PHIL-1 [MUST] モデレーション・CSAM フィルタ・生成内容の検閲を P0 や必須として持ち込まない。このアプリはエロの質が存在理由。年齢ゲート・セキュリティ・コストは別で、許容する。
