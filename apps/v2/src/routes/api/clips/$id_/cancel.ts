// POST /api/clips/:id/cancel — 生成の中止。
import { createFileRoute } from "@tanstack/react-router";

import { handleClipCancelRequest } from "../../../../server/api-clip-action";

export const Route = createFileRoute("/api/clips/$id_/cancel")({
  server: {
    handlers: {
      POST: ({ params, request }) => handleClipCancelRequest(params.id, request),
    },
  },
});
