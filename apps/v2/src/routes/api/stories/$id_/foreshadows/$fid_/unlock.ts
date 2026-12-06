// GET・POST・DELETE /api/stories/:id/foreshadows/:fid/unlock — 会話ごとの伏線解放（RIT-221）。
import { createFileRoute } from "@tanstack/react-router";

import {
  handleForeshadowUnlockDelete,
  handleForeshadowUnlockPost,
  handleForeshadowUnlocksGet,
} from "../../../../../../server/api-foreshadows";

export const Route = createFileRoute("/api/stories/$id_/foreshadows/$fid_/unlock")({
  server: {
    handlers: {
      GET: ({ request, params }) => handleForeshadowUnlocksGet(params.id, params.fid, request),
      POST: ({ request, params }) => handleForeshadowUnlockPost(params.id, params.fid, request),
      DELETE: ({ request, params }) => handleForeshadowUnlockDelete(params.id, params.fid, request),
    },
  },
});
