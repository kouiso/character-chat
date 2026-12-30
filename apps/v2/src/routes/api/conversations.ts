// DELETE /api/conversations — 履歴をすべて削除（1 対 1 の会話だけ。グループは残す）。
import { createFileRoute } from "@tanstack/react-router";

import { handleAllConversationsDeleteRequest } from "../../server/api-conversation-bulk";

export const Route = createFileRoute("/api/conversations")({
  server: {
    handlers: {
      DELETE: ({ request }) => handleAllConversationsDeleteRequest(request),
    },
  },
});
