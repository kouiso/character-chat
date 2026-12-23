// GET/DELETE /api/characters/:id/conversations — この子との会話の一覧と、まとめて削除。
import { createFileRoute } from "@tanstack/react-router";

import { handleCharacterConversationsRequest } from "../../../../server/api-conversation-bulk";

export const Route = createFileRoute("/api/characters/$id_/conversations")({
  server: {
    handlers: {
      GET: ({ params, request }) => handleCharacterConversationsRequest(params.id, request),
      DELETE: ({ params, request }) => handleCharacterConversationsRequest(params.id, request),
    },
  },
});
