# #311（PR 557）画面の証跡

- 対象: `claude/311-t19` の `eeb74746bbfe57a8d448c0c630430fe52450471b`
- 画面: 390x844（静止画は 2 倍の解像度）。vite dev の実サーバ、`V2_FAKE_MODEL=1`、空のローカル D1
- 見本: 板の台詞だけ。顔の絵は `doc/design/v2/board/img/suzu.jpg`
- 板の状態は TalkMore 8・TalkRewrite 11 の計 19（Issue の「7・9 の 16」より多いので全部撮った）。`state.md` は head に無く、`doc/design/v2/docs/STATES.md` を使った

## 静止画（左が板、右が実画面）

| ファイル | 状態 | 差し替え |
|---|---|---|
| TalkMore-01.jpg | 返事の「…」を開いた時 | なし |
| TalkMore-02.jpg | 印を付けた時・コピーした直後 | なし |
| TalkMore-03.jpg | 別の返事を最後まで切り替えた時 | なし |
| TalkMore-04.jpg | 声を用意している時 | `/api/tts` を返さない |
| TalkMore-05.jpg | 声の用意に時間がかかっている時 | `/api/tts` を返さない |
| TalkMore-06.jpg | 声で聞いている時 | `/api/tts` に無音 WAV |
| TalkMore-07.jpg | 別の返事がまだ無い時 | なし |
| TalkMore-08.jpg | うまくいかなかった時 | branch（regenerate・activate）と marks を 500、clipboard を拒否。「会話なし」は実際に削除 |
| TalkRewrite-01.jpg | 自分の発言の「…」を開いた時 | なし |
| TalkRewrite-02.jpg | 書き直している時 | なし |
| TalkRewrite-03.jpg | 書き直す文が長すぎる時 | なし |
| TalkRewrite-04.jpg | 空のまま書き直そうとした時 | なし |
| TalkRewrite-05.jpg | 書き直すを押した時 | なし |
| TalkRewrite-06.jpg | 流れを分けている間 | branch の POST を返さない |
| TalkRewrite-07.jpg | 流れを分けて再生成したあと | なし |
| TalkRewrite-08.jpg | 元の流れへ戻った時 | なし |
| TalkRewrite-09.jpg | 流れを分けられなかった時 | rewrite を 500 |
| TalkRewrite-10.jpg | ここから戻ったあと | なし |
| TalkRewrite-11.jpg | うまくいかなかった時 | rewrite・truncate・restore を 500。「会話なし」は実際に削除 |
| extra-image-after-reply-menu.png | 返事の後に画像がある会話でメニューを開いた所 | なし |
| extra-image-after-reply-regenerate.png | 同じ会話で「再生成」を押した所（失敗する） | なし |

## 動画（差し替えなし）

`video-<名前>.webm`・`.gif`（幅 390）・`-frames.jpg`（前後のコマ）。

| 名前 | 操作 |
|---|---|
| rewrite | 書き直し → 確認シート → このまま再生成 |
| flow | 流れを分けて再生成 → 元の流れへ → 別の流れへ |
| rewind | ここから戻る |
| continue | 戻した会話を開き直す → ここから続ける |

録画だけに、押した場所の丸印と、コマ落ち防止の見えない 1px を足している。

## 板と違って見えた点（コードは直していない）

パスは `apps/v2/src/` から。

1. **返事の吹き出しの上に空白の行が出る**（TalkRewrite-07、video-flow・rewrite）。`<action>` と `<dialogue>` の間の改行が次の台詞の頭に付く。`lib/message-layers.ts:49` で付けている。直し方: 台詞の層の頭の改行を落とす（`content.replace(/^\n+/, "")` とし、`pendingWhitespace` の改行も足さない）。
2. **分かれ目が送り出せないことがある**（TalkRewrite-07）。流れを分けた直後、「ここから別の流れ」が画面の上に隠れる（1 の空白の分）。一度の指送り・車輪で上端まで届くと下へ引き戻される。`component/chat-message-log.tsx:36` の `scrollTop > 0` が、送り終えた後に 0 を見て追従を止めないのが原因とみている。直し方: `scrollHeight > clientHeight` で判定する。ヘッドレス Chromium で確認（実機は未確認）。この PR より前からの判定。
3. **返事の後に画像があると「別の返事」が消え、「再生成」が失敗する**（extra-*.png）。画像の行が次の turn になり、`component/chat-view.tsx:2643` がそれを最新の返事と数える。`server/api-branch.ts:152` は発言の無い turn を 404 にする。「（画像を生成した）」の吹き出しも出る（`server/image-generation.ts:704` の文がそのまま表示される）。直し方: 最新の返事を数える時に画像・動画の行を外し、本文がこの札だけの行は吹き出しを出さない。板 TalkMore-01 は画像と「別の返事 2/3」が一緒に出る形。
4. **長すぎる文で「書き直す」が画面の外に残る**（TalkRewrite-03）。`component/talk-rewrite.tsx:33` の寄せ直しが `[empty]` だけ。直し方: `[empty, over]`（`over` の宣言を上へ移す）。
5. **入力欄が 2 段**（全画面）。板は「＋・入力欄・送る」が 1 行。`component/talk-screen.css:244-268` の意図した作り（#444）。合わせるならこの media query を外す。
6. **空の時の送るボタンが灰色**。板は桃色。`component/talk-screen.css:207`。直し方: `:disabled` の色を板の桃色（薄め）にする。
7. **心の声の札に「▾」がある**。板には無い。`component/chat-message.css:134-136`。直し方: 板に合わせるなら `.v2-inner-toggle::after` を消す。

指した行が PR 557 より前からあるか（`git blame` で base `71a7a35` と比較）:

- 前からある行: 1（`message-layers.ts` は PR の差分に無い）、2、3（画像の行を新しい turn に置く作りも前から。PR は番号の選び方を変えた）、5、6、7
- この PR の行: 4（`talk-rewrite.tsx:33`）

行が古くても、この PR の画面で初めて見える形になった可能性までは確かめていない。

そのほか気づいた点（板の外）:

- 分けずに「このまま再生成」すると、書き直す前の発言への返事も「別の返事 4/4」に混ざる（video-rewrite）。
- 流れの分かれ目は開き直すと消える（`hook/use-rewrite.ts:1-2` に書いてある作り）。
- 見出しの雰囲気の点の色と区切り線が板と少し違う（`component/talk-screen.css:693` 付近。この PR の板の外）。
- 候補の文は偽モデルの応答なので板の見本と違う。

## 撮り直し方

```sh
export EVIDENCE_TMP=$(mktemp -d)
bash 311/tool/up.sh <eeb7474 の worktree> 3157
# apps/v2/.dev.vars が無ければ up.sh が偽モデル用を作る
# 顔の絵を手元の R2 へ（apps/v2 で 1 回）
for k in demo/suzu.jpg sub/demo-rin/scene.jpg; do pnpm exec wrangler r2 object put adult-ai-images/$k --file ../../doc/design/v2/board/img/suzu.jpg --content-type image/jpeg --local --persist-to ../../.wrangler/state; done
node 311/tool/board-states.mjs <worktree>/doc/design/v2/board <板の出力> TalkMore TalkRewrite
APP=<worktree>/apps/v2 node 311/tool/shots.mjs <静止画の出力>
APP=<worktree>/apps/v2 node 311/tool/videos.mjs <動画の出力> <コマの出力>
python3 -I 311/tool/pair.py <板の出力> <静止画の出力> <出力>
```
