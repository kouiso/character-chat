// POST /api/stories/:id/chapters/:cid/comic — 章の4コマ変換（RIT-217）。
import { createFileRoute } from "@tanstack/react-router";

import { handleChapterComicPost } from "../../../../../../server/api-story-media";
import { handleChapterJobStop, readJob } from "../../../../../../server/chapter-stop";

export const Route = createFileRoute("/api/stories/$id_/chapters/$cid_/comic")({
  server: {
    handlers: {
      POST: ({ params, request }) => handleChapterComicPost(params.id, params.cid, request),
      DELETE: ({ params, request }) =>
        handleChapterJobStop(params.id, params.cid, readJob(request)),
    },
  },
});
