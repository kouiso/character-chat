// POST /api/stories/:id/chapters/:cid/illustration — 章挿絵の生成（RIT-215）。
import { createFileRoute } from "@tanstack/react-router";

import { handleChapterIllustrationPost } from "../../../../../../server/api-story-illustration";
import { handleChapterJobStop, readJob } from "../../../../../../server/chapter-stop";

export const Route = createFileRoute("/api/stories/$id_/chapters/$cid_/illustration")({
  server: {
    handlers: {
      POST: ({ params, request }) => handleChapterIllustrationPost(params.id, params.cid, request),
      DELETE: ({ params, request }) =>
        handleChapterJobStop(params.id, params.cid, readJob(request)),
    },
  },
});
