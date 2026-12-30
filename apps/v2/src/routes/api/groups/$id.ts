// PATCH/DELETE /api/groups/:id — 立場・返事の数などの設定を直す / グループを消す。
import { createFileRoute } from "@tanstack/react-router";

import { handleGroupSetting } from "../../../server/api-group";
import { handleGroupDeleteRequest } from "../../../server/api-group-delete";

export const Route = createFileRoute("/api/groups/$id")({
  server: {
    handlers: {
      PATCH: ({ params, request }) => handleGroupSetting(request, params.id),
      DELETE: ({ params, request }) => handleGroupDeleteRequest(params.id, request),
    },
  },
});
