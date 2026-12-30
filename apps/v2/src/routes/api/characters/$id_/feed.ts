import { createFileRoute } from "@tanstack/react-router";

import { handleFeedRequest } from "../../../../server/api-feed";

export const Route = createFileRoute("/api/characters/$id_/feed")({
  server: {
    handlers: {
      GET: ({ request, params }) => handleFeedRequest(params.id, request),
    },
  },
});
