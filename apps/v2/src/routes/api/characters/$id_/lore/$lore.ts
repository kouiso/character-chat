import { createFileRoute } from "@tanstack/react-router";

import { handleLoreDelete, handleLoreUpdate } from "../../../../../server/api-lore";

export const Route = createFileRoute("/api/characters/$id_/lore/$lore")({
  server: {
    handlers: {
      PUT: ({ request, params }) => handleLoreUpdate(params.id, params.lore, request),
      DELETE: ({ request, params }) => handleLoreDelete(params.id, params.lore, request),
    },
  },
});
