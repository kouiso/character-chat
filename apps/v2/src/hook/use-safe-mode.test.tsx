// 「もう一度」の読み直し中に設定を変えた時、古い応答で上書きしないことを見る。
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { useSafeMode, useSafeModeFailure, writeSafeModeCache } from "./use-safe-mode";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const deferred = () => {
  let resolve: (response: Response) => void = () => {};
  const promise = new Promise<Response>((done) => {
    resolve = done;
  });
  return { promise, resolve };
};

const render = () => renderHook(() => ({ safeMode: useSafeMode(), failure: useSafeModeFailure() }));

describe("useSafeModeFailure", () => {
  it("読み直し中に切り替えたら、古い応答で戻さない", async () => {
    const retried = deferred();
    vi.stubGlobal(
      "fetch",
      vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(Response.json({}, { status: 500 }))
        .mockReturnValueOnce(retried.promise),
    );
    const { result } = render();
    await waitFor(() => expect(result.current.failure.failed).toBe(true));
    act(() => result.current.failure.retry());
    act(() => writeSafeModeCache(true));
    await act(async () => retried.resolve(Response.json({ safeMode: false })));
    expect(result.current.safeMode).toBe(true);
  });

  it("切り替えた後に最初の読み取りが失敗しても、失敗の札を出さない", async () => {
    const first = deferred();
    vi.stubGlobal("fetch", vi.fn<typeof fetch>().mockReturnValueOnce(first.promise));
    const { result } = render();
    act(() => writeSafeModeCache(true));
    await act(async () => first.resolve(Response.json({}, { status: 500 })));
    expect(result.current.failure.failed).toBe(false);
    expect(result.current.safeMode).toBe(true);
  });
});
