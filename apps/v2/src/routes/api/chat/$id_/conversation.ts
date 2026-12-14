// DELETE /api/chat/:id/conversation — 会話 1 件の削除（#171/#189）。
// ?conversationId は必須。POST /api/chat/:id と分け、読み書きの入口を追いやすくする。
import { createFileRoute } from "@tanstack/react-router";

import { handleConversationDeleteRequest } from "../../../../server/api-conversation-delete";

export const Route = createFileRoute("/api/chat/$id_/conversation")({
  server: {
    handlers: {
      DELETE: ({ request, params }) => handleConversationDeleteRequest(params.id, request),
    },
  },
});
