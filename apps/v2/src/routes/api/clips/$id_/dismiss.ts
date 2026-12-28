// POST /api/clips/:id/dismiss — 失敗の知らせを閉じる。
import { createFileRoute } from "@tanstack/react-router";

import { handleClipDismissRequest } from "../../../../server/api-clip-action";

export const Route = createFileRoute("/api/clips/$id_/dismiss")({
  server: {
    handlers: {
      POST: ({ params, request }) => handleClipDismissRequest(params.id, request),
    },
  },
});
