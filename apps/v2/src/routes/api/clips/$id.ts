// GET /api/clips/:id — クリップ生成状態のポーリング。DELETE は削除。
import { createFileRoute } from "@tanstack/react-router";

import { handleClipDeleteRequest } from "../../../server/api-clip-action";
import { handleClipStatusRequest } from "../../../server/api-clips";

export const Route = createFileRoute("/api/clips/$id")({
  server: {
    handlers: {
      GET: ({ params }) => handleClipStatusRequest(params.id),
      DELETE: ({ params, request }) => handleClipDeleteRequest(params.id, request),
    },
  },
});
