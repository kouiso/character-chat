import { createFileRoute } from "@tanstack/react-router";

import { handleDiaryRequest } from "../../../../server/api-feed";

export const Route = createFileRoute("/api/characters/$id_/diary")({
  server: {
    handlers: {
      GET: ({ request, params }) => handleDiaryRequest(params.id, request),
    },
  },
});
