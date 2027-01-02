// POST /api/clips/:id/retry — 同じ内容でつくり直す。
import { createFileRoute } from "@tanstack/react-router";

import { handleClipRetryRequest } from "../../../../server/api-clip-action";

export const Route = createFileRoute("/api/clips/$id_/retry")({
  server: {
    handlers: {
      POST: ({ params, request }) => handleClipRetryRequest(params.id, request),
    },
  },
});
