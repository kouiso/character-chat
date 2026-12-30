// サーバと端末の時刻帯が違っても、ホームの日時が食い違いにならないことを確かめる。
import { act } from "react";
import { hydrateRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import { formatHomeTime, LocalStamp } from "./home-screen";

afterEach(() => vi.unstubAllEnvs());

describe("ホームの日時", () => {
  it("サーバが UTC でも、食い違いを出さずに端末の時刻を出す", async () => {
    const time = Date.UTC(2027, 0, 1, 0, 35);
    const stamp = <LocalStamp text={() => formatHomeTime(time)} />;
    vi.stubEnv("TZ", "UTC");
    const box = document.createElement("div");
    box.innerHTML = renderToString(stamp);
    vi.stubEnv("TZ", "Asia/Tokyo");
    const onRecoverableError = vi.fn();
    const root = await act(async () => hydrateRoot(box, stamp, { onRecoverableError }));
    expect(onRecoverableError).not.toHaveBeenCalled();
    expect(box.textContent).toBe("9:35");
    act(() => root.unmount());
  });
});
