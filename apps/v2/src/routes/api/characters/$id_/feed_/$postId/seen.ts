import { createFileRoute } from "@tanstack/react-router";

import { handlePostSeenRequest } from "../../../../../../server/api-feed";

export const Route = createFileRoute("/api/characters/$id_/feed_/$postId/seen")({
  server: {
    handlers: {
      POST: ({ request, params }) => handlePostSeenRequest(params.id, params.postId, request),
    },
  },
});
