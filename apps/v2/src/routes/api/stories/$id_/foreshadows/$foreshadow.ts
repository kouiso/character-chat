import { createFileRoute } from "@tanstack/react-router";

import {
  handleForeshadowDelete,
  handleForeshadowUpdate,
} from "../../../../../server/api-foreshadow";

export const Route = createFileRoute("/api/stories/$id_/foreshadows/$foreshadow")({
  server: {
    handlers: {
      PUT: ({ request, params }) => handleForeshadowUpdate(params.id, params.foreshadow, request),
      DELETE: ({ request, params }) =>
        handleForeshadowDelete(params.id, params.foreshadow, request),
    },
  },
});
