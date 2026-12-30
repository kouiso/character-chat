// この会話の記憶／記憶をすべて の確かめ（板 Memory・DeleteConfirm「記憶をすべて」）。
import { requestDelete } from "../lib/delete-request";

import { DeleteConfirmSheet } from "./delete-confirm-sheet";

export const MemoryResetSheet = ({
  characterId,
  characterName,
  // null なら、この子との全部の会話
  conversationId,
  onDone,
  onClose,
}: {
  characterId: string;
  characterName: string;
  conversationId: string | null;
  onDone: () => void;
  onClose: () => void;
}) => (
  <DeleteConfirmSheet
    title={
      conversationId
        ? "この会話の記憶を削除しますか？"
        : `${characterName}の記憶をすべて削除しますか？`
    }
    body={
      conversationId
        ? [
            `この会話で${characterName}が覚えた事が、すべて消えます。`,
            "やり取りと、ほかの会話の記憶は残ります。",
            "元に戻せません。",
          ]
        : ["ほかの会話で覚えた事も、すべて消えます。", "やり取りは残ります。元に戻せません。"]
    }
    confirmLabel={conversationId ? "削除する" : "すべて削除する"}
    failure={{ message: "記憶を削除できませんでした。", note: "記憶は残っています。" }}
    onConfirm={() => {
      const query = conversationId ? `?conversationId=${encodeURIComponent(conversationId)}` : "";
      return requestDelete(`/api/chat/${encodeURIComponent(characterId)}/memory${query}`);
    }}
    onDone={onDone}
    onClose={onClose}
  />
);
