// GET /api/history — 履歴の一覧と本文の検索。
import { createFileRoute } from "@tanstack/react-router";

import { handleHistoryRequest } from "../../server/api-history";

export const Route = createFileRoute("/api/history")({
  server: {
    handlers: {
      GET: ({ request }) => handleHistoryRequest(request),
    },
  },
});
