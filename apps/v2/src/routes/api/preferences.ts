// /api/preferences — AI がおぼえた好み。GET=読む、PATCH=1 項目を書き換える、
// POST=書き換えを元に戻す、DELETE=最初に戻す。
import { createFileRoute } from "@tanstack/react-router";

import {
  handlePreferenceReadRequest,
  handlePreferenceResetRequest,
  handlePreferenceUndoRequest,
  handlePreferenceWriteRequest,
} from "../../server/api-learned-preference";

export const Route = createFileRoute("/api/preferences")({
  server: {
    handlers: {
      GET: () => handlePreferenceReadRequest(),
      PATCH: ({ request }) => handlePreferenceWriteRequest(request),
      POST: ({ request }) => handlePreferenceUndoRequest(request),
      DELETE: () => handlePreferenceResetRequest(),
    },
  },
});
