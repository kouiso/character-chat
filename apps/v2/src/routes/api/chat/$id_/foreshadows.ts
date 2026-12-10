// GET・POST /api/chat/:id/foreshadows — 会話の伏線の解放状態と手での解放・取り消し（#374）。
import { createFileRoute } from "@tanstack/react-router";

import {
  handleConversationForeshadowAction,
  handleConversationForeshadowList,
} from "../../../../server/api-conversation-foreshadow";

export const Route = createFileRoute("/api/chat/$id_/foreshadows")({
  server: {
    handlers: {
      GET: ({ request, params }) => handleConversationForeshadowList(params.id, request),
      POST: ({ request, params }) => handleConversationForeshadowAction(params.id, request),
    },
  },
});
