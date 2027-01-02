# #311（PR 557）直した後の画面

- 対象: `claude/311-t19` の `0b13e83`（直す前は `eeb7474`。直す前の画面は一つ上の `311/`）
- 画面: 390x844（静止画は 2 倍の解像度）。vite dev の実サーバ、`V2_FAKE_MODEL=1`、手元の D1
- 画像・動画の生成は実行していない。行は手元の D1 に直接入れた
- 動画の行の実体は、顔の絵から作った無音の **WebM** を `videos/dec0de00-0001.mp4` の鍵・`video/mp4` の型で手元の R2 に置いた（mp4 の実体での再生は確かめていない）
- 撮ったのは変わった画面だけ

| ファイル | 状態 | 差し替え |
|---|---|---|
| TalkRewrite-02 / 03 / 04 / 10 .jpg | 心の声の札に印が無い。03 は手で送らなくても「書き直す」が見える | なし |
| TalkRewrite-07.jpg | 吹き出しの上の空行が無く「ここから別の流れ」が見える | なし |
| TalkRewrite-08.jpg | 元の流れへ戻った時 | なし |
| TalkRewrite-11.jpg | うまくいかなかった時 | rewrite・truncate・restore を 500。「会話なし」は実際に削除 |
| image-after-reply-menu.jpg / -regenerate.jpg | 画像の行がある会話のメニューと再生成（4/4 まで成功） | なし |
| video-after-reply-menu.jpg / -regenerate.jpg | 動画の行がある会話のメニューと再生成（4/4 まで成功） | なし |
| inner-collapsed.jpg | 心の声をたたんだ時（右向きの三角は残した） | なし |
| video-rewrite / video-flow の .webm・.gif・-frames.jpg | 書き直し、流れの行き来 | なし |
| video-rewind / video-continue の .webm・.gif・-frames.jpg | ここから戻る、開き直して「ここから続ける」（心の声の札に「▾」が無い） | なし |

## 画面で確かめた事

- `tool/media-flow.mjs`: 画像・動画の行それぞれで、再生成 → 前の返事 → 次の返事 → ここから戻る → ここから続ける。行は 1 本のまま、戻る間は active=2 で非表示、続けると active=1 で再表示（12/12 ok）
- `tool/scroll.mjs`: 車輪 1 回で scrollTop 896 → 0（scrollHeight 1228、clientHeight 332）。引き戻されない

## 撮り直し方

```sh
export EVIDENCE_TMP=$(mktemp -d)
bash 311/after/tool/up.sh <0b13e83 の worktree> 3157
# apps/v2 で
for k in demo/suzu.jpg sub/demo-rin/scene.jpg; do pnpm exec wrangler r2 object put adult-ai-images/$k --file ../../doc/design/v2/board/img/suzu.jpg --content-type image/jpeg --local --persist-to ../../.wrangler/state; done
ffmpeg -loop 1 -i ../../doc/design/v2/board/img/suzu.jpg -t 2 -vf scale=480:-2 -c:v libvpx -b:v 600k -an /tmp/demo.webm
pnpm exec wrangler r2 object put adult-ai-images/videos/dec0de00-0001.mp4 --file /tmp/demo.webm --content-type video/mp4 --local --persist-to ../../.wrangler/state
APP=<worktree>/apps/v2 node 311/after/tool/shots.mjs <出力> [状態キー...]
APP=<worktree>/apps/v2 node 311/after/tool/videos.mjs <動画の出力> <コマの出力>
```

板と並べる絵は、`311/tool/board-states.mjs` の切り出しと上の静止画を横に並べて作った。
