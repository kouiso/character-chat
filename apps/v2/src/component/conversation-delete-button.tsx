// #171/#309: 会話 1 件の削除入口。確かめは共通のシート（板 DeleteConfirm「会話」）。
import { useState } from "react";

import { fetchConversations, requestDelete } from "../lib/delete-request";

import { DeleteConfirmSheet } from "./delete-confirm-sheet";

export const ConversationDeleteButton = ({
  characterId,
  characterName,
  conversationId,
  onDeleted,
  onOpenChange,
}: {
  characterId: string;
  characterName: string;
  conversationId: string | null;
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
      <button type="button" className="v2-talk-menu-row" onClick={openSheet}>
        会話を削除
      </button>
      {confirming && (
        <DeleteConfirmSheet
          title="この会話を削除しますか？"
          body={[
            `「${name ?? `${characterName}との会話`}」のやり取りと、`,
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
