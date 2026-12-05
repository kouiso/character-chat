// POST /api/chat/:id/branch-options — 「選択肢」スタイルの物語の分かれ道を返す（#359）。
import { createFileRoute } from "@tanstack/react-router";

import { handleBranchOptionsRequest } from "../../../../server/api-branch-options";

export const Route = createFileRoute("/api/chat/$id_/branch-options")({
  server: {
    handlers: {
      POST: ({ request, params }) => handleBranchOptionsRequest(params.id, request),
    },
  },
});
