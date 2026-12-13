import { createFileRoute } from "@tanstack/react-router";

import { handleAccountDeleteRequest } from "../../server/api-account";

export const Route = createFileRoute("/api/account")({
  server: {
    handlers: {
      DELETE: ({ request }) => handleAccountDeleteRequest(request),
    },
  },
});
