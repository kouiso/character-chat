# Documents（資料）390×844 証跡

板: `doc/design/v2/board/Documents.dc.html`。実装画像は 390×844 CSS px・DSF2（保存は 780×1688 px）。
撮影は `apps/v2` の vite dev server（local D1、Basic `e2e:e2e-local-pass`、外部 API モック）に、Playwright Chromium から入って行った。文書 API の応答は状態ごとにブラウザ内で制御し、外部ネットワークへは出ていない。

再撮影（事前に `apps/v2` の vite dev server を `localhost:3102` で立て、local D1 に撮影用キャラ `char-codex-sample` がある状態。`APP_URL`・`CHARACTER_ID` で差し替えられる）:

```bash
node script/design/documents-capture.mjs
node script/design/documents-board-fragments.mjs
python3 script/design/documents-comparisons.py
```

## 状態と画像

`cmp/` は左=板・右=実装の 792×844 px 比較画像。板は 1 枚の長尺へ fragment を積んだ形なので、比較用に 390×844 viewport へ並べ直している。fragment が短い状態は、板の通常状態の左端から拾った背景グラデーションの上へ置く。sheet・toast の状態は下端へ置く。

| 実装画像 | 比較 | 板の状態 | 再現 |
|---|---|---|---|
| 01-normal.png | cmp/cmp-01-normal.png | 資料がある時 | 有効・無効の切替つき一覧 |
| 02-many-long-title.png | cmp/cmp-02-many-long-title.png | 資料がたくさんある時（長い題） | 9 件。長い題は 1 行で省略 |
| 07-detail-sheet.png | cmp/cmp-07-detail-sheet.png | 資料の行を押した時 | 詳細シート。注記 11 の容量表示つき |
| 12-add-selected.png | cmp/cmp-12-add-selected.png | 文書を選んだあと | 追加シート。題は空で、文書名を placeholder に出す |
| 13-add-busy.png | cmp/cmp-13-add-busy.png | 足している間 | POST を保留し「足しています」 |
| 08-delete-confirm.png | cmp/cmp-08-delete-confirm.png | 削除の確かめ | `やめる` / `削除する` |
| 09-delete-busy.png | cmp/cmp-09-delete-busy.png | 消している間 | DELETE を保留し「削除しています」 |
| 11-delete-toast.png | cmp/cmp-11-delete-toast.png | 削除したあと | 削除 toast |
| 03-empty.png | cmp/cmp-03-empty.png | 資料がまだない時 | 空状態 |
| 04-list-loading.png | cmp/cmp-04-list-loading.png | 読み込んでいる時 | 一覧 GET を保留し骨組み |
| 14-upload-slow.png | cmp/cmp-14-upload-slow.png | 読み込みに時間がかかっている資料 | POST 保留のまま 6 秒経過 |
| 15-upload-stopped.png | cmp/cmp-15-upload-stopped.png | 読み込むのを止めた資料 | upload の AbortController を中断 |
| 06-offline.png | cmp/cmp-06-offline.png | オフラインの時 | `navigator.onLine=false` + GET abort |
| 17-upload-too-large.png | cmp/cmp-17-upload-too-large.png | 足せなかった時（大きすぎる） | 5MB+1B の文書 |
| 18-upload-unsupported.png | cmp/cmp-18-upload-unsupported.png | 足せなかった時（読めない形） | PNG を選択 |
| 19-upload-unreadable.png | cmp/cmp-19-upload-unreadable.png | 足せなかった時（文字を読めない） | PDF 抽出失敗相当の 422 |
| 23-upload-empty.png | cmp/cmp-23-upload-empty.png | 足せなかった時（中身が空） | 0B の文書 |
| 05-list-error.png | cmp/cmp-05-list-error.png | 読み込めなかった時 | 一覧 GET 500 |
| 16-upload-row-error.png | cmp/cmp-16-upload-row-error.png | 読み込めなかった資料がある時 | シートを閉じたあと POST 503 |
| 20-upload-general-error.png | cmp/cmp-20-upload-general-error.png | 足せなかった時 | 開いているシート内で POST 503 |
| 21-toggle-error.png | cmp/cmp-21-toggle-error.png | 切り替えられなかった時 | PATCH 500。楽観更新を戻す |
| 10-delete-error.png | cmp/cmp-10-delete-error.png | 削除できなかった時 | DELETE 500。シート内に再送導線 |
| 22-document-not-found.png | cmp/cmp-22-document-not-found.png | 資料が見つからなかった時 | PATCH 404 |

## 板・issue との食い違い

- 板の人物名・文書名・日付は見本なので、実装ではキャラ名 `Codex Sample` と撮影用データを使う。
- issue の状態数は Documents(6)・Documents-2(16) の 22 個だが、板 HTML には `読み込むのを止めた資料` も描かれていて 23 帯ある。この実装・テスト・証跡は板にある 23 状態で揃えた。
- issue は `doc/design/v2/text/Documents.txt` / `Documents-2.txt` を参照するが、この checkout には `text/` が無い。文言は板 HTML の visible text を正本に合わせた。
- 注記 11 の「資料の容量だけ出した」に合わせ、詳細シートへ容量（例 `128 B`）を出す。15 件・5MB の上限そのものは、板に表示が無いので出していない。5MB 超は client validation、15 件超は API の 409 で失敗状態へ入る。
- API の upload は同期的で、サーバに processing status は無い。`読み込みに時間がかかっている資料` と `読み込むのを止めた資料` は、クライアント側の in-flight upload と AbortController で表している。
- タイトル入力の client maxLength は設計メモの 100 文字。サーバは既存 API のとおり 120 文字へ切る。

## 見え方の確認メモ

- `cmp-01-normal` の件数は板の見本と違うが、行の高さ・switch・余白は同じ部品で出ている。
- `cmp-12-add-selected` の入力欄に見える文書名は placeholder。入力値は空で、入れない時は文書名を送る。
- `cmp-07-detail-sheet` だけ、注記 11 の容量行が板より多い。
