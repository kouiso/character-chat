// GET /api/tts/status — 読み上げ機に届くか（RIT-210）。
import { createFileRoute } from "@tanstack/react-router";

import { handleTtsStatus } from "../../../server/api-tts-status";

export const Route = createFileRoute("/api/tts_/status")({
  server: {
    handlers: {
      GET: () => handleTtsStatus(),
    },
  },
});
