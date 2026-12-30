import { createFileRoute } from "@tanstack/react-router";

import { handlePostImageRequest } from "../../../../../../server/api-feed";

export const Route = createFileRoute("/api/characters/$id_/feed_/$postId/image")({
  server: {
    handlers: {
      GET: ({ params }) => handlePostImageRequest(params.id, params.postId),
    },
  },
});
