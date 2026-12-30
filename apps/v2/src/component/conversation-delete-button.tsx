// #171/#309: 会話 1 件の削除入口。確かめは共通のシート（板 DeleteConfirm「会話」）。
import { useState } from "react";

import { fetchConversations, requestDelete } from "../lib/delete-request";

import { DeleteConfirmSheet } from "./delete-confirm-sheet";

const TrashIcon = () => (
  <svg viewBox="0 0 24 24" aria-hidden="true">
    <path d="M5 7h14M9 7V5h6v2M7 7l1 12a1 1 0 0 0 1 1h6a1 1 0 0 0 1-1l1-12" />
  </svg>
);

export const ConversationDeleteButton = ({
  characterId,
  characterName,
  conversationId,
  conversationName,
  onDeleted,
  onOpenChange,
}: {
  characterId: string;
  characterName: string;
  conversationId: string | null;
  // 呼ぶ側がもう知っている名前。一覧の読み込みを待つ間と失敗した時に使う
  conversationName?: string;
  onDeleted: () => void;
  // 板はメニューを出さずに確かめだけを出すので、親に隠してもらう
  onOpenChange?: (open: boolean) => void;
}) => {
  const [confirming, setConfirming] = useState(false);
  const [name, setName] = useState<string | null>(null);

  if (!conversationId) return null;

  const toggle = (open: boolean) => {
    setConfirming(open);
    onOpenChange?.(open);
  };

  const openSheet = () => {
    toggle(true);
    // 名前が取れなくても削除はできるようにする
    void fetchConversations(characterId)
      .then((list) => setName(list.find((item) => item.id === conversationId)?.name ?? null))
      .catch(() => setName(null));
  };

  return (
    <>
      <button type="button" className="v2-talk-menu-delete" onClick={openSheet}>
        <TrashIcon />
        会話を削除
      </button>
      {confirming && (
        <DeleteConfirmSheet
          title="この会話を削除しますか？"
          body={[
            `「${name ?? (conversationName || `${characterName}との会話`)}」のやり取りと、`,
            "この会話の記憶・アルバムが消えます。",
            "元に戻せません。",
          ]}
          failure={{ message: "会話を削除できませんでした。", note: "会話は残っています。" }}
          onConfirm={() =>
            requestDelete(
              `/api/chat/${encodeURIComponent(characterId)}/conversation?conversationId=${encodeURIComponent(conversationId)}`,
            )
          }
          onDone={() => {
            toggle(false);
            onDeleted();
          }}
          onClose={() => toggle(false)}
        />
      )}
    </>
  );
};
