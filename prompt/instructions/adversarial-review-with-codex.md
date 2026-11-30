# マージ前のレビューは Devin Review を通す（Codex の敵対レビューは使わん）

自分の変更を自分の観点だけで見ると、想定した経路しか踏まん。品質を判定する時は
自分以外のレビューを通してから結論を出す。このリポジトリは公開リポジトリなので、
その役は Codex の敵対レビューやのうて Devin Review（devin-ai-integration の
レビュー Bot。「Devin Review found N potential issues」とコメントする）が受け持つ。

理由: 提案した本人が採点すると出来レースになる。反証は別のレビュアーにやらせる。

ファイル名は `adversarial-review-with-codex.md` のまま残す。`AGENTS.md`・
`.claude/rules/`（シンボリックリンク）・各 bridge ファイルと過去の文書がこの名前で
参照しとるため。

## WHEN / THEN

WHEN 次のいずれかを行う
- PR を出す前の最終確認
- 「直った」「動いた」「合格」と判定する
- 計測の土台になるコード（ハーネス、採点、ゲート）を変更する
- 結果保証行為（マージ、完了宣言、外部への品質主張）

THEN 現在の head に対して Devin Review が走っとる状態にし、Devin Review が挙げた指摘を
全部直すか、成立せん理由を返信で示してスレッドを resolve してから進む。

PR を作る前の最終確認では PR がまだ無いので、Devin Review は要らん。ここは自分の確認と
手元の検査で足りる。Devin Review の合格は、PR を作ってからマージするまでの条件や。

マージ前の合格条件:

- Devin Review が **現在の head** で走っとる。古い head への指摘は数えん。push したら
  走り直しを待つ
- Devin Review が挙げた指摘が全部、直した（修正コミット）か答えた（返信つき）状態で、
  スレッドが resolve されとる
- 反証を試みた形跡が無い「問題なし」だけの返事は合格やない

## 指摘の扱い

- NEVER 指摘を無視して進む。潰すか、成立せん理由を証拠つきで書くかの二択。
- NEVER レビュー Bot の自己申告を証拠として採用する。指摘された箇所は自分で開いて確かめる。
- 指摘が正しかった場合は、直した上で「戻すと落ちる」ことまで確認する。

## Detection

- PR をマージした AND 現在の head で Devin Review が走っとらん = VIOLATION
- Devin Review が指摘を返した AND 直しても答えてもへんまま進んだ（スレッド未 resolve）= VIOLATION
- Codex の敵対レビューを通したことを、Devin Review の代わりの合格根拠にした = VIOLATION

Origin: 2026-07-26 局長「品質チェックする時はcodexの敵対レビューも受けてください」。
2026-11-30 磯貝さん「CharacterchatはCodexレビュ）デハナク公開リポジトリなのでDevinreviewを使ってください。」
により、このリポジトリでは Codex の敵対レビューの代わりに Devin Review を使う（公開リポジトリのため）。
