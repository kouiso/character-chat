// /api/chat/:id/conversation — 会話 1 件の名前と関係（#305/#172）と削除（#171/#189）。
// ?conversationId は必須。POST /api/chat/:id と分け、読み書きの入口を追いやすくする。
import { createFileRoute } from "@tanstack/react-router";

import { handleConversationDeleteRequest } from "../../../../server/api-conversation-delete";
import {
  handleConversationMetaPatch,
  handleConversationMetaRead,
} from "../../../../server/api-conversation-meta";

export const Route = createFileRoute("/api/chat/$id_/conversation")({
  server: {
    handlers: {
      GET: ({ request, params }) => handleConversationMetaRead(params.id, request),
      PATCH: ({ request, params }) => handleConversationMetaPatch(params.id, request),
      DELETE: ({ request, params }) => handleConversationDeleteRequest(params.id, request),
    },
  },
});
