// GET/POST/PUT /api/groups/:id/messages — 履歴の取得、発言と返事（SSE）、別の返事を選ぶ。
import { createFileRoute } from "@tanstack/react-router";

import { handleGroupMessages } from "../../../../server/api-group";

export const Route = createFileRoute("/api/groups/$id_/messages")({
  server: {
    handlers: {
      GET: ({ request, params }) => handleGroupMessages(request, params.id),
      POST: ({ request, params }) => handleGroupMessages(request, params.id),
      PUT: ({ request, params }) => handleGroupMessages(request, params.id),
    },
  },
});
