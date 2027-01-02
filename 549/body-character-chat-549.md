## 関連Issue

Closes #322

マージ先が `claude/237-base` なので、マージしても自動では閉じません。`claude/237-base` を main に入れた時（#556）に #322 を閉じます。

## 概要

v2 の「できあがり」の画面を、板 CreateResult の 18 状態で足す。

<details><summary>くわしく</summary>

親は #237。target は `claude/237-base`。#323（#546）は土台にマージ済みで、このブランチへ取り込んだ。issue には 17 とあるが、板と `states-kinds.json` は 18 なので 18 に合わせた。

</details>

## やったこと

- こだわってつくるの「つくる」から、できあがりの画面へ進む
- 下書きを少しずつ表示し、ことばで直す・やり直す・話す操作を足した
- 別のタブの分は、確かめて置き換える
- 余白・線・影・アイコンを板の値にそろえた

<details><summary>くわしく</summary>

- こだわってつくる（`/characters/wizard`）と、`/characters/create`の「つくる」から、できあがりの画面へ進む
- 下書きは少しずつ受け取り、できた所から読める。顔は別の要求にして、顔の失敗で文を消さない
- ことばで直す、ぜんぶやり直す、描き直す、自分の画像を使う、細かく編集、つくりかけの削除、話す、始まり方を選んで話す
- 下書きの API（`/api/characters/draft`）
  - body に `feedback`（500 字まで）、`base`（いまの下書き）、`stream` を足した。`base` と `stream` は計画に無い。`base` が無いと直しで別の子になり、`stream` が無いと途中の状態を出せないため
  - 返す欄に tagline・tags・appearance・privateNotes・見た目の 4 欄を足した（schema と migration は変えていない）
  - 欄の上限を保存の口（`lib/character-limit.ts`）と同じにした（名前 80→40、話し方 1000→500、ひとこと 2000→1000）
  - 本文の上限を 8KB から 48KB にした
- 18歳未満の確認を、直す言葉・いまの下書き・途中の文・返ってきた下書きにも掛ける。保存は今までの土台の確認を通る。途中の文は `\uXXXX` などを復号した形で確かめ、書きかけの文の末尾 24 字は続きか終わりが届くまで送らない。生成した文を断る時の文には、一致した語を入れない
- 別のタブが書いたつくりかけは書き換えも削除もせず、「別の画面に、つくりかけがあります。」と知らせて「この子で置き換える」を出す。押すと確かめのシート（既存の部品）で消える子の名前を見せてから置き換える
- 板に無い文とボタン（上の知らせ、「この子で置き換える」、確かめのシートの文と「置き換える」）を足した。理由は、書いた物を上書きで失わないため
- 板に無い文とボタン「この子はすでに作られています。」「作られた子を開く」「新しい子として保存」を足した（できあがりの画面と編集の画面）。理由は、別の画面で直した分を知らせなしに上書きせず、2 人目も黙ってつくらないため
- 顔を送れなかった時の「画像を選び直す」は CreateResult の板に無い（切り抜きからつくる画面にある文と同じ）。理由は、その場で別の画像を選べるようにするため
- 保存できた後に会話へ移れない時の文「会話を開けませんでした。」「キャラは保存できています。」を足した。保存した後に直すと直しが残らないので、この時は直す・やり直す・描き直す・置き換えを押せない
- `claude/237-base`（`e9aa1926` まで）を取り込んだ。できあがりのつくりかけは `tagsText` を書かない（#546 の下書き移行で、書くと「細かく編集」でタグが消える）
- 板との差を直した。「削除」の枠、区切り線、「秘めた面」の線と山形、吹き出しの影、メニューの行の線と矢印、名前の折り返し、字数の位置。「✓」「…」の文字は絵に置き換えた
- 保存できなかった札は区切り線の上へ出す。「始まり方を選んで話す」は、保存中と、保存できなかった時は隠した。会話へ移れない時は出す。見出し・ボタン・メニューの行の高さ、字の太さ、字間を板に合わせた
- 顔を描いている途中で「話す」を押した時は描くのを止め、保存していない顔を画面に出さない
- 保存の送り直しで 2 人目をつくらない。画面が作成 ID を決めて `Idempotency-Key` で送り、つくりかけにも残す。同じ持ち主の同じ中身の再送は、作成済みの子を返す。中身が違う再送は上書きせず 409（`already_created`）で断り、「作られた子を開く」と「新しい子として保存」を出す。他人の ID は 403。DB の migration は無い
- 顔の画像が見つからない（409 `avatar_missing`）時は、理由と「描き直す」の案内を出す
- 削除の確かめのボタンを暗い赤と図像に、置き換えの確かめに「元に戻せません。」を足した。直す文の字数は 8 割を超えたら出す。長引く時の題と文を直した
- 下の帯を画面の下に固定し（KIT.md:825）、押せない「始まり方を選んで話す」の字を副の色にした（KIT.md:840）
- 板の文書の読み替え: 状態は `docs/STATES.md` と `states-kinds.json`、文は `board/` と `docs/WORDING.md`、値は `docs/KIT.md`

</details>

## 影響範囲

「つくる」を押すと、文の生成と顔の画像生成を 1 回ずつ呼ぶ。文の上限は 1500 から 3000 に上げた。

<details><summary>くわしく</summary>

- こだわってつくるの「つくる」は、`/characters/new` の確認画面ではなく、できあがりの画面へ進む（文の生成を 1 回呼び、続けて顔の画像生成も自動で 1 回呼ぶようになる。自分の画像を選んだ時は描かない）。合わせて既存の試験を書き換えた
- `/characters/create` の「つくる」も同じ。`CreateCharacterEntry` に `onGenerate` と `initial` を足し、本番で通らなくなった `/characters/create` 側の下書き生成（`generate()`）とその試験は消した
- 文の生成の `maxTokens` を 1500 から 3000 にした（返す欄が増えたため。1 回の費用の上限が上がる）
- 下書きの API は、話しながら決める・物語からつくるも使う。上の上限と返す欄の変更が効く
- こだわってつくるの「ほかに」「自由に書く」は 500 字で止まる

### CSS の値

`create-result.css` は `design-token.css` の変数を使う。板にあって段に無い寸法は「できあがりの画面（#322）」の変数を足した。px のまま残したのは次の値。板の場所は `doc/design/v2/board/CreateResult.dc.html` の状態の見出し。

| 値 | 何の寸法 | 板の場所 |
|---|---|---|
| 330px | 顔の絵の高さ | できあがり |
| 1px | ことばで直す欄の枠の太さ | できあがり |
| 1px | 「描き直す」と「…」の間の線の太さ | できあがり |
| 4px | 進みの帯の太さ | つくっている間 |
| 180px | ことばで直す欄が伸びる高さの上限（`create-result.css` と `create-result.tsx` の `FEEDBACK_MAX_HEIGHT_PX`。会話の入力欄と同じ伸び方） | 板に無い |
| 2px | ことばで直す欄の上下の余白の計算で引く、上下の枠の分 | できあがり（枠の太さ 1px × 2） |
| 480px | PC の幅で中身と下の帯を中央に置く幅（確かめのシート `confirm-sheet.css` と同じ） | 板に無い |
| 340px | この幅以下では「描き直す」を絵だけにする境目 | 板に無い |

</details>

## 挙動確認・テスト等

01〜18 は左が板、右が実画面（390×844）。02b とくわしくの中の画像は実画面だけ。AI と顔の絵は代役。

<details><summary>動画</summary>

直して話すまで（音なし。[mp4](https://raw.githubusercontent.com/kouiso/character-chat/3fc4eaa1d0766475d310bb8f573244bcef79f49f/549/revise-talk.mp4)）

![直して話すまで](https://raw.githubusercontent.com/kouiso/character-chat/3fc4eaa1d0766475d310bb8f573244bcef79f49f/549/revise-talk.gif)

別のタブの分を置き換え（音なし。[mp4](https://raw.githubusercontent.com/kouiso/character-chat/3fc4eaa1d0766475d310bb8f573244bcef79f49f/549/replace-other-tab.mp4)）

![別のタブの分を置き換え](https://raw.githubusercontent.com/kouiso/character-chat/3fc4eaa1d0766475d310bb8f573244bcef79f49f/549/replace-other-tab.gif)

始まり方を選んで話す（音なし。[mp4](https://raw.githubusercontent.com/kouiso/character-chat/3fc4eaa1d0766475d310bb8f573244bcef79f49f/549/choose-start.mp4)）

![始まり方を選んで話す](https://raw.githubusercontent.com/kouiso/character-chat/3fc4eaa1d0766475d310bb8f573244bcef79f49f/549/choose-start.gif)

戻る、細かく編集、つくりかけの削除（音なし。[mp4](https://raw.githubusercontent.com/kouiso/character-chat/3fc4eaa1d0766475d310bb8f573244bcef79f49f/549/back-edit-delete.mp4)）

![戻る、細かく編集、つくりかけの削除](https://raw.githubusercontent.com/kouiso/character-chat/3fc4eaa1d0766475d310bb8f573244bcef79f49f/549/back-edit-delete.gif)

</details>

#### 01 つくっている間

![01 つくっている間](https://raw.githubusercontent.com/kouiso/character-chat/3fc4eaa1d0766475d310bb8f573244bcef79f49f/549/state-01.png)

#### 02 できあがり

![02 できあがり](https://raw.githubusercontent.com/kouiso/character-chat/3fc4eaa1d0766475d310bb8f573244bcef79f49f/549/state-02.png)

#### 02b できあがり（下へ送った所）

![02b できあがり（下へ送った所）](https://raw.githubusercontent.com/kouiso/character-chat/3fc4eaa1d0766475d310bb8f573244bcef79f49f/549/02b.png)

#### 03 ことばで直す文が長すぎる

![03 ことばで直す文が長すぎる](https://raw.githubusercontent.com/kouiso/character-chat/3fc4eaa1d0766475d310bb8f573244bcef79f49f/549/state-03.png)

#### 04 「…」をひらいた

![04 「…」をひらいた](https://raw.githubusercontent.com/kouiso/character-chat/3fc4eaa1d0766475d310bb8f573244bcef79f49f/549/state-04.png)

#### 05 ぜんぶやり直す確かめ

![05 ぜんぶやり直す確かめ](https://raw.githubusercontent.com/kouiso/character-chat/3fc4eaa1d0766475d310bb8f573244bcef79f49f/549/state-05.png)

#### 06 長い名前・ひとこと

![06 長い名前・ひとこと](https://raw.githubusercontent.com/kouiso/character-chat/3fc4eaa1d0766475d310bb8f573244bcef79f49f/549/state-06.png)

#### 07 長引く

![07 長引く](https://raw.githubusercontent.com/kouiso/character-chat/3fc4eaa1d0766475d310bb8f573244bcef79f49f/549/state-07.png)

#### 08 つくれなかった

![08 つくれなかった](https://raw.githubusercontent.com/kouiso/character-chat/3fc4eaa1d0766475d310bb8f573244bcef79f49f/549/state-08.png)

#### 09 オフライン

![09 オフライン](https://raw.githubusercontent.com/kouiso/character-chat/3fc4eaa1d0766475d310bb8f573244bcef79f49f/549/state-09.png)

#### 10 途中で止まった

![10 途中で止まった](https://raw.githubusercontent.com/kouiso/character-chat/3fc4eaa1d0766475d310bb8f573244bcef79f49f/549/state-10.png)

#### 11 顔がまだ

![11 顔がまだ](https://raw.githubusercontent.com/kouiso/character-chat/3fc4eaa1d0766475d310bb8f573244bcef79f49f/549/state-11.png)

#### 12 顔だけ描けなかった

![12 顔だけ描けなかった](https://raw.githubusercontent.com/kouiso/character-chat/3fc4eaa1d0766475d310bb8f573244bcef79f49f/549/state-12.png)

#### 13 保存している間

![13 保存している間](https://raw.githubusercontent.com/kouiso/character-chat/3fc4eaa1d0766475d310bb8f573244bcef79f49f/549/state-13.png)

#### 14 保存できなかった

![14 保存できなかった](https://raw.githubusercontent.com/kouiso/character-chat/3fc4eaa1d0766475d310bb8f573244bcef79f49f/549/state-14.png)

#### 15 直している間

![15 直している間](https://raw.githubusercontent.com/kouiso/character-chat/3fc4eaa1d0766475d310bb8f573244bcef79f49f/549/state-15.png)

#### 16 直せなかった

![16 直せなかった](https://raw.githubusercontent.com/kouiso/character-chat/3fc4eaa1d0766475d310bb8f573244bcef79f49f/549/state-16.png)

#### 17 やり直せなかった

![17 やり直せなかった](https://raw.githubusercontent.com/kouiso/character-chat/3fc4eaa1d0766475d310bb8f573244bcef79f49f/549/state-17.png)

#### 18 つくりかけを残せない

![18 つくりかけを残せない](https://raw.githubusercontent.com/kouiso/character-chat/3fc4eaa1d0766475d310bb8f573244bcef79f49f/549/state-18.png)

<details><summary>くわしく</summary>

画像と動画は head `3be6b70a104621b8aacbe330a3a4a6c01e0f0baf` で撮った。手元の空の D1 と合成データ。AI・顔の絵・始まり方の生成は代役で、保存と画像の送り出しは手元の本物の API。失敗の状態は、要求やブラウザの機能をわざと失敗させて出した。字を 1.3 倍の画像は、字の大きさの変数を書き換えた模擬。`3be6b70a` の push で `task ci:fast`（v2 の lint・型検査・試験を含む）が通った。

#### ことばで直す欄が伸びた所

![ことばで直す欄が伸びた所](https://raw.githubusercontent.com/kouiso/character-chat/3fc4eaa1d0766475d310bb8f573244bcef79f49f/549/grown.png)

#### ことばで直す文が 401 字

![ことばで直す文が 401 字](https://raw.githubusercontent.com/kouiso/character-chat/3fc4eaa1d0766475d310bb8f573244bcef79f49f/549/x401.png)

#### 長引く（自分の画像。顔は描かない）

![長引く（自分の画像。顔は描かない）](https://raw.githubusercontent.com/kouiso/character-chat/3fc4eaa1d0766475d310bb8f573244bcef79f49f/549/slow-own.png)

#### 削除の確かめ

![削除の確かめ](https://raw.githubusercontent.com/kouiso/character-chat/3fc4eaa1d0766475d310bb8f573244bcef79f49f/549/delete-confirm.png)

#### 削除できなかった

![削除できなかった](https://raw.githubusercontent.com/kouiso/character-chat/3fc4eaa1d0766475d310bb8f573244bcef79f49f/549/delete-failed.png)

#### やり直している間

![やり直している間](https://raw.githubusercontent.com/kouiso/character-chat/3fc4eaa1d0766475d310bb8f573244bcef79f49f/549/redoing.png)

#### 顔を送っている間

![顔を送っている間](https://raw.githubusercontent.com/kouiso/character-chat/3fc4eaa1d0766475d310bb8f573244bcef79f49f/549/uploading.png)

#### 顔を送れなかった

![顔を送れなかった](https://raw.githubusercontent.com/kouiso/character-chat/3fc4eaa1d0766475d310bb8f573244bcef79f49f/549/upload-failed.png)

#### 秘めた面をひらいた

![秘めた面をひらいた](https://raw.githubusercontent.com/kouiso/character-chat/3fc4eaa1d0766475d310bb8f573244bcef79f49f/549/secret.png)

#### 置き換えの確かめ

![置き換えの確かめ](https://raw.githubusercontent.com/kouiso/character-chat/3fc4eaa1d0766475d310bb8f573244bcef79f49f/549/replace-confirm.png)

#### すでに作られている（できあがりの画面）

![すでに作られている（できあがりの画面）](https://raw.githubusercontent.com/kouiso/character-chat/3fc4eaa1d0766475d310bb8f573244bcef79f49f/549/taken-result.png)

#### すでに作られている（編集の画面）

![すでに作られている（編集の画面）](https://raw.githubusercontent.com/kouiso/character-chat/3fc4eaa1d0766475d310bb8f573244bcef79f49f/549/taken-edit.png)

#### 会話を開けなかった

![会話を開けなかった](https://raw.githubusercontent.com/kouiso/character-chat/3fc4eaa1d0766475d310bb8f573244bcef79f49f/549/talk-failed.png)

#### 幅 320

![幅 320](https://raw.githubusercontent.com/kouiso/character-chat/3fc4eaa1d0766475d310bb8f573244bcef79f49f/549/w320.png)

#### 幅 320（下へ送った所）

![幅 320（下へ送った所）](https://raw.githubusercontent.com/kouiso/character-chat/3fc4eaa1d0766475d310bb8f573244bcef79f49f/549/w320b.png)

#### 字を 1.3 倍

![字を 1.3 倍](https://raw.githubusercontent.com/kouiso/character-chat/3fc4eaa1d0766475d310bb8f573244bcef79f49f/549/big.png)

#### 字を 1.3 倍（下へ送った所）

![字を 1.3 倍（下へ送った所）](https://raw.githubusercontent.com/kouiso/character-chat/3fc4eaa1d0766475d310bb8f573244bcef79f49f/549/bigb.png)

#### PC（1280×800）

![PC（1280×800）](https://raw.githubusercontent.com/kouiso/character-chat/3fc4eaa1d0766475d310bb8f573244bcef79f49f/549/pc.png)

</details>

## 相談・共有したいこと

画面に出る文・人名は、代役の AI が返す見本です。

<details><summary>くわしく</summary>

- 途中の文は末尾 24 字を送らないので（やったこと）、短い「始まり方」は書き終わるまで出ない
- 「細かく編集」は、まだ保存していない子なので `/characters/new` へ、つくりかけを持って移る
- 顔を描いている途中で「話す」を押すと、顔なしで保存される（あとから描き直せる）
- 保存の応答を失った後に、同じ子を別の所で直してから送り直すと、上書きせず「この子はすでに作られています。」を出す。「作られた子を開く」で保存済みの子を開くか、「新しい子として保存」で手元の中身を別の子にする
- 次の 1 つは KIT に答えが無いので変えていない。左が今、右が案（画面だけの模擬）

保存中に下の行が消えて「話す」が 56px 下がる

![保存中の下の帯](https://raw.githubusercontent.com/kouiso/character-chat/3fc4eaa1d0766475d310bb8f573244bcef79f49f/549/bar-compare.png)

板との差で、残っている物（コードは変えていない）

- 03：板の直す欄は 1 行で文が切れる。実画面は 180px まで伸びる
- 04：板の「…」のメニューには影と上の光があるが、実画面には無い
- 07：板は進みの札と「止めても…」だけ。実画面は下に中身の枠も出る
- 10：板は「性格と見た目」が ✓、実画面は ●（代役の途中の分に見た目が無いため）。実画面は「はじまりのひとこと まだできていません」の行も出る
- 顔の絵（代役）、進みの帯の長さ（動き）、板の切り出しの外にある部分の差は、コードの差ではない

</details>

## 対応しないこと

- 話しながら決める・物語からつくるは、今も `/characters/new` へ進む

https://claude.ai/code/session_01Cv4a6EdCVgT9t3c3ikjpHb





