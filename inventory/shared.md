# #309 の共通部品（枝 claude/309-delete-confirm、commit d08ecef。パスは apps/v2/src/）

## a. 確かめのシート
component/delete-confirm-sheet.tsx  (開いている間だけ描く。描けば showModal、外せば閉じて元の所へフォーカス)
  <DeleteConfirmSheet
     title={ReactNode}                 // 折らせたくない尾は <span className="v2-confirm-nowrap">
     body={string[]}                   // 1 要素 1 行
     target={<DeleteTargetCard>..</DeleteTargetCard>}   // 任意。消す対象
     confirmLabel="すべて削除する"      // 省略時「削除する」
     failure={{ message: "◯◯を削除できませんでした。", note: "◯◯は残っています。" }}  // サーバの文は出さない
     onConfirm={async () => { ... }}   // throw で failure。一部残りは {message, note, body} を return
     onDone={...} onClose={...} />
  消している間・失敗の「もう一度」・二度押し止め・Esc/暗幕止めは中でやる。
component/confirm-sheet.tsx
  <ConfirmSheet title actions busy? onDismiss>本文</ConfirmSheet>   // 土台。TalkSheet の上にも重ねられる
  <UnsavedConfirmSheet onKeep onDiscard />   // 保存せずに閉じますか？／編集に戻る／保存せずに閉じる
CSS: component/confirm-sheet.css（.v2-confirm-*）。試験は src/test/setup.ts の showModal の身代わりで動く。
役割は role="alertdialog"、名前は題。

## b. 知らせ（下に 1 行、4 秒、1 度に 1 つ）
lib/toast.ts: showToast({ text, action?: { label: "元に戻す", run } }) / dismissToast()
  全読み直し（location.assign）で移る時は showToastAfterReload("会話を削除しました")
component/toast.tsx の <ToastHost /> は routes/__root.tsx に置き済み。画面側で置き直さない。
下タブのある画面は自動でタブのすぐ上。既存の画面ごとの知らせ（meet/voice/memory/documents）は置き換えていない。
試験: render(<ToastHost />) か、画面の試験では lib/toast の currentToast() を見る。

## c. 字の数え
component/char-count.tsx: <CharCount label="こだわり" count={n} max={1000} multiline? />
  1 行の欄は 8 割超で出る。multiline はいつも。超過で「こだわりは 1,000 文字までです。いま 1,001 文字です。」
  保存ボタンを押せなくするのは呼ぶ側。
  （既存の画面内の数え: component/chat-view.tsx の TalkCounter、create-wizard.tsx。置き換えていない）

## migration（commit 85c802c）
drizzle/20261223100335_v2_clip_drop_character_fk.sql: v2_clip.character_id の FK を外す表の作り直し（行・列・索引は同じ）。
試験 packages/db/src/clip-character-fk.test.ts。上に乗る枝で db:generate すると、この snapshot が前提になる。
キャラ削除でストーリー・クリップを残す実装（delete-cascade.ts）はこの後の commit。

## 削除の部品と API（commit a6d68b9）
- component/conversation-bulk-delete-sheet.tsx: <ConversationBulkDeleteSheet scope={{kind:"all"}} | {{kind:"character",characterId,characterName,count}} onDone onClose />（#333 の履歴の全消し、#308 のプロフィール「…」から使う）
- component/group-delete-sheet.tsx: <GroupDeleteSheet groupId title onDone onClose />
- component/character-delete-button.tsx: <CharacterDeleteSheet characterId name conversations onDone onClose />（一覧は lib/delete-request の fetchConversations）
- API: GET/DELETE /api/characters/:id/conversations（GET は {conversations:[{id,name,updatedAt}]}）、DELETE /api/conversations、DELETE /api/groups/:id
- 会話の名前: server/conversation-list.ts（題 → 場面「時・場所」 → 「{子}との会話」）
- 1 件の会話削除の芯: server/api-conversation-delete.ts の deleteOneConversation
- commit 701a17e: 確かめのシートが開発時の二重実行で開いた直後に閉じる不具合を直した。701a17e 以降を土台にする
