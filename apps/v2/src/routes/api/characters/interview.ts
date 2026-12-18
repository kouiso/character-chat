import { createFileRoute } from "@tanstack/react-router";

import { handleCharacterInterviewRequest } from "../../../server/api-character-interview";

export const Route = createFileRoute("/api/characters/interview")({
  server: {
    handlers: {
      POST: ({ request }) => handleCharacterInterviewRequest(request),
    },
  },
});
