// @vitest-environment node
import { describe, expect, it } from "vitest";

import { preventSharedCaching } from "./private-cache";

describe("応答を共有キャッシュに載せない", () => {
  it("認証済みの静的ファイルやSSEも共有キャッシュに残さない", async () => {
    const response = preventSharedCaching(
      new Response("data: hello\n\n", {
        headers: {
          "content-type": "text/event-stream",
          "cache-control": "public,max-age=3600",
          vary: "Accept",
        },
      }),
    );
    // 宣言済みの方針は残し、共有キャッシュへ載る public だけ私用へ倒す。
    expect(response.headers.get("cache-control")).toBe("private,max-age=3600");
    expect(response.headers.get("vary")).toBe("Accept, Authorization");
    expect(response.headers.get("content-type")).toBe("text/event-stream");
    expect(await response.text()).toBe("data: hello\n\n");
  });

  it.each([
    ["no-cache", "private, no-cache"],
    ["max-age=31536000, immutable", "private, max-age=31536000, immutable"],
    ["no-store", "no-store"],
    ["private, max-age=60", "private, max-age=60"],
  ])("cache-control: %s は共有キャッシュに載らん形 %s にする", (declared, expected) => {
    // no-cache は再検証の指定で保存は禁じん。ログインを Access だけに寄せたので private を必ず足す。
    const response = preventSharedCaching(
      new Response("x", { headers: { "cache-control": declared } }),
    );
    expect(response.headers.get("cache-control")).toBe(expected);
  });

  it("方針を宣言しとらん応答だけ no-store にする", async () => {
    const response = preventSharedCaching(new Response("{}", { headers: {} }));
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(response.headers.get("pragma")).toBe("no-cache");
    expect(response.headers.get("vary")).toBe("Authorization");
  });
});
