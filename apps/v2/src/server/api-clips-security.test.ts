// クリップの変更 API は生成費用・再生数・行の削除を伴う。cross-site からは
// platform を開く前に弾く。
// @vitest-environment node
import { describe, expect, it, vi } from "vitest";

vi.mock("./platform", () => ({
  getPlatform: async () => {
    throw new Error("platform must not be read for a rejected request");
  },
}));

import {
  handleClipCancelRequest,
  handleClipDeleteRequest,
  handleClipDismissRequest,
  handleClipRetryRequest,
} from "./api-clip-action";
import { handleClipPlayRequest, handleClipStartRequest } from "./api-clips";

const request = (url: string, method: string) =>
  new Request(`http://localhost${url}`, {
    method,
    headers: { "sec-fetch-site": "cross-site" },
  });

describe("クリップ API の cross-site 防御", () => {
  it("生成・再生・中止・削除・閉じる・作り直しを 403 で弾く", async () => {
    const responses = await Promise.all([
      handleClipStartRequest(request("/api/clips", "POST")),
      handleClipPlayRequest("clip", request("/api/clips/clip/play", "POST")),
      handleClipCancelRequest("clip", request("/api/clips/clip/cancel", "POST")),
      handleClipDeleteRequest("clip", request("/api/clips/clip", "DELETE")),
      handleClipDismissRequest("clip", request("/api/clips/clip/dismiss", "POST")),
      handleClipRetryRequest("clip", request("/api/clips/clip/retry", "POST")),
    ]);
    expect(responses.map((response) => response.status)).toEqual([403, 403, 403, 403, 403, 403]);
  });
});
