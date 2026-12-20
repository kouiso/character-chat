import { createFileRoute } from "@tanstack/react-router";

import { handleOpeningsRequest } from "../../../../server/api-openings";

export const Route = createFileRoute("/api/characters/$id_/openings")({
  server: {
    handlers: {
      POST: ({ request, params }) => handleOpeningsRequest(params.id, request),
    },
  },
});
