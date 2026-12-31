// GET/PUT /api/characters/:id/preference — この子との画像の設定。
import { createFileRoute } from "@tanstack/react-router";

import {
  handleCharacterPreferenceGet,
  handleCharacterPreferencePut,
} from "../../../../server/api-character-preference";

export const Route = createFileRoute("/api/characters/$id_/preference")({
  server: {
    handlers: {
      GET: ({ params }) => handleCharacterPreferenceGet(params.id),
      PUT: ({ request, params }) => handleCharacterPreferencePut(params.id, request),
    },
  },
});
