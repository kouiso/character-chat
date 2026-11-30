// POST /api/characters/draft — キーワードからキャラの下書きを返す（おまかせ、#362）。
import { createFileRoute } from "@tanstack/react-router";

import { handleCharacterDraftRequest } from "../../../server/api-character-draft";

export const Route = createFileRoute("/api/characters/draft")({
  server: {
    handlers: {
      POST: ({ request }) => handleCharacterDraftRequest(request),
    },
  },
});
