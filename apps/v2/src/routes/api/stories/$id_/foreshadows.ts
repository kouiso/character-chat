// GET・POST /api/stories/:id/foreshadows — 伏線一覧・作成（RIT-219）。
import { createFileRoute } from "@tanstack/react-router";

import { handleForeshadowsGet, handleForeshadowsPost } from "../../../../server/api-foreshadows";

export const Route = createFileRoute("/api/stories/$id_/foreshadows")({
  server: {
    handlers: {
      GET: ({ params }) => handleForeshadowsGet(params.id),
      POST: ({ request, params }) => handleForeshadowsPost(params.id, request),
    },
  },
});
