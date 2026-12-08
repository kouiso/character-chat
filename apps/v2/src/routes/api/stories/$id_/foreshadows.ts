import { createFileRoute } from "@tanstack/react-router";

import { handleForeshadowCreate, handleForeshadowList } from "../../../../server/api-foreshadow";

export const Route = createFileRoute("/api/stories/$id_/foreshadows")({
  server: {
    handlers: {
      GET: ({ params }) => handleForeshadowList(params.id),
      POST: ({ request, params }) => handleForeshadowCreate(params.id, request),
    },
  },
});
