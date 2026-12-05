import { createFileRoute } from "@tanstack/react-router";

import { handleLoreCreate, handleLoreList } from "../../../../server/api-lore";

export const Route = createFileRoute("/api/characters/$id_/lore")({
  server: {
    handlers: {
      GET: ({ params }) => handleLoreList(params.id),
      POST: ({ request, params }) => handleLoreCreate(params.id, request),
    },
  },
});
