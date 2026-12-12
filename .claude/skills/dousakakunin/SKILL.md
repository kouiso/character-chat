---
name: dousakakunin
description: 動作確認の証跡（スクショ・画面録画・注釈つきの画像や動画）を作る手順。変更が実物で動くかを確かめる時、スクショや動画を撮る時、画像に赤枠や注釈を入れる時、PR に before/after を貼る時に使う。「動作確認して」「スクショ撮って」「証跡」「before/after」「赤枠」と言われた時に読む。
---

# dousakakunin: 動作確認の証跡を作る

撮って終わりは証拠にならない。実物を動かし、対象を指す注釈を入れ、送る前に自分の目で見て、初めて「確認した」と言える。

外部の skill はそのまま使い、足りない所だけをここに置く。`shot-annotate` と `video-frames` は repo に無い。手元の skill に入れて使う。無ければ、画像は Read で開いて目で見る。動画は `ffmpeg -ss` で1コマずつ切り出して見る。

| 用途 | 使う物 |
| --- | --- |
| 画像に注釈 | skill `shot-annotate`（commte/shot-annotate、無改変） |
| 動画のコマを抜いて見る | skill `video-frames`（mugnimaestra/video-frames-skill、無改変） |
| 偽物よけ・動画への注釈 | この skill の `scripts/` |

## 手順

1. **合格条件を1行で書く。** 撮る前に、対象の名前で書く（例「『検証101』が一覧から消えて 5/30 → 4/30 になる」）。件数やバッジだけでは、狙った対象が変わった証明にならない。
2. **before を撮る。** 実装の前に、変える画面を after と同じ台本・同じ条件で撮る。比較元が無いと、変わった事を示せない。
3. **実物で撮る。** 選ぶ→押す→結果のように手順をたどって分かる物は動画、1画面で分かる物は画像にする。最後の操作の結果が映り終わり、落ち着いた画面が数秒入るまで録る。
4. **偽物でない事を確かめる。** 注釈の前に必ず通す。応答の差し替えや、実アプリでないページで撮った物は証跡にしない。

   ```
   uv run --script .claude/skills/dousakakunin/scripts/check-source.py <撮影スクリプト> [--transcript <セッションの jsonl>]
   ```

   `clean` が出れば進む。`FAKE` が出たら注釈を入れず、実物で撮り直す。
5. **注釈を入れる。**
   - 画像: skill `shot-annotate` に従う。日本語フォントは `fc-list :lang=ja file` で探して `--font` に渡す。渡さないと日本語が豆腐（□）になる。
   - 動画: 注釈を JSON（`[{"start":0.5,"end":2.0,"box":[x,y,w,h],"label":"ここを押す"}]`。秒と動画の実寸ピクセル）に書いて焼き込む。出力は H.264・faststart・音なしの mp4。秒は撮影スクリプトの経過時間から決めない（数百 ms ずれて、スクロール中の空白に枠が乗る）。操作の前後を手順 6 の `-ss` で切り出して見てから決める。

     ```
     uv run --script .claude/skills/dousakakunin/scripts/annotate-video.py --in rec.webm --out ann.mp4 --notes notes.json
     ```
6. **送る前に自分の目で見る。** 画像は Read で開く。動画は skill `video-frames` でコマを抜き、抜いたコマを全部 Read で見る。決め手の瞬間と注釈の出入りは、ちょうどの秒を切り出して見る。

   ```
   ffmpeg -v error -ss <秒> -i ann.mp4 -frames:v 1 <置き場>/at-<秒>.png
   ```

   見た物を「t=4.0s 一覧から『検証101』が消えている」の形で1行ずつ書き、手順 1 の合格条件と突き合わせる。DOM の数値やスクリプトの出力が絵と食い違ったら絵を採る。満たさなければ送らず、原因を直しに戻る。
7. **渡す。** PR へは `gh pr edit <N> -R kouiso/character-chat --body-file body.md --attach ./ann.png --attach ./ann.mp4`（gh 2.99 以上）。動画は `head -c 4096 ann.mp4 | grep -ac moov` が 1 以上である事を確かめる。0 だと再生できず、ダウンロード扱いになる。

## 撮り方

- **普通の画面:** Playwright のスクリプトを Node で直接動かす。`chromium.launch({ headless: true, args: ['--mute-audio'] })`、動画は `browser.newContext({ recordVideo: { dir, size } })`。`page.on('console')` と `page.on('response')` で、console のエラーと 400 番台以上の応答も控える。押す対象が画面の外にある時は `locator.scrollIntoViewIfNeeded()` で見える位置に出してから撮る。
- **ログインが要る本番の画面（v1）:** skill `prod-verify` の手順（サービストークン）で入る。普段使いのブラウザのプロファイルは使わない。`page.route` で `route.continue` にヘッダーを足すだけの注入は偽物ではない（`script/verify/prod-shot.ts`）。応答を返す `fulfill` は偽物扱いになる。
- **v2:** `apps/v2` で `pnpm dev`（port 3100）を起動して撮る。手元のアプリには認証が無い（ログインは出した先の Cloudflare Access が担う）。
- **有料の経路（OpenRouter・Novita）:** 実際の会話・画像生成は、明示された時だけ実物で撮る。それ以外はアプリ側のモックモデル（`APP_ENV=test V2_FAKE_MODEL=1`）で動かして撮り、どこまで確かめたかを書く。
- **画面に写らない物（設定値・API の応答・ログ）:** skill `shot-annotate` の「画面に写らないものを図にする」に従う。値は実物から取る。

## 置き場と貼り先

- 証跡は `.work/verify/<作業名>/` に、生の画像・撮影スクリプト・注釈つきの物を並べて置く。`.work/` は gitignore 済みなので commit に混ざらない。`/tmp` は再起動で消える。
- 公開リポジトリなので、アダルト内容や秘匿情報が写る画像・動画は GitHub の PR や Issue に貼らない。手元に置くか、Linear に貼る。

## 依存が落ちて画面が出ない時

1. 実物を手元で動かせるか先に調べる（ブランチ・設定）。
2. 動かせるなら実物で撮る。
3. それでも偽装する時は、頼む文の中で「これは偽装なので確認にならない」と先に書き、実物に切り替えたら偽装を消す。
