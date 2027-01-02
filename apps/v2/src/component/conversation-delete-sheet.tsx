// #309 板 DeleteConfirm「会話」。トークのメニューと履歴の行が同じ確かめを出す。
import { forgetActiveConversation } from "../lib/chat-session";
import { requestDelete } from "../lib/delete-request";

import { DeleteConfirmSheet } from "./delete-confirm-sheet";

export const ConversationDeleteSheet = ({
  characterId,
  conversationId,
  name,
  onDone,
  onClose,
}: {
  characterId: string;
  conversationId: string;
  name: string;
  onDone: () => void;
  onClose: () => void;
}) => (
  <DeleteConfirmSheet
    title="この会話を削除しますか？"
    body={[`「${name}」のやり取りと、`, "この会話の記憶・アルバムが消えます。", "元に戻せません。"]}
    failure={{ message: "会話を削除できませんでした。", note: "会話は残っています。" }}
    onConfirm={async () => {
      await requestDelete(
        `/api/chat/${encodeURIComponent(characterId)}/conversation?conversationId=${encodeURIComponent(conversationId)}`,
      );
      forgetActiveConversation(characterId, conversationId);
    }}
    onDone={onDone}
    onClose={onClose}
  />
);
