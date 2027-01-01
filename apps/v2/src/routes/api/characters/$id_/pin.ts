// PATCH /api/characters/:id/pin — 「いつもの子」の印（板 Profile）。
import { createFileRoute } from "@tanstack/react-router";

import { handlePinRequest } from "../../../../server/api-pin";

export const Route = createFileRoute("/api/characters/$id_/pin")({
  server: {
    handlers: {
      PATCH: ({ params, request }) => handlePinRequest(params.id, request),
    },
  },
});
