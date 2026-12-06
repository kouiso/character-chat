// GET・PUT・DELETE /api/stories/:id/foreshadows/:fid — 伏線取得・更新・削除（RIT-219）。
import { createFileRoute } from "@tanstack/react-router";

import {
  handleForeshadowDelete,
  handleForeshadowGet,
  handleForeshadowPut,
} from "../../../../../server/api-foreshadows";

export const Route = createFileRoute("/api/stories/$id_/foreshadows/$fid")({
  server: {
    handlers: {
      GET: ({ params }) => handleForeshadowGet(params.id, params.fid),
      PUT: ({ request, params }) => handleForeshadowPut(params.id, params.fid, request),
      DELETE: ({ params }) => handleForeshadowDelete(params.id, params.fid),
    },
  },
});
