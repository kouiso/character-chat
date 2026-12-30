// DELETE /api/groups/:id — グループを消す。
import { createFileRoute } from "@tanstack/react-router";

import { handleGroupDeleteRequest } from "../../../server/api-group-delete";

export const Route = createFileRoute("/api/groups/$id")({
  server: {
    handlers: {
      DELETE: ({ params, request }) => handleGroupDeleteRequest(params.id, request),
    },
  },
});
