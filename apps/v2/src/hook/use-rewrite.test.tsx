// 書き直しの失敗の札が、別の発言の書き直しへ持ち越されないことを確かめる。
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useRewrite } from "./use-rewrite";

const runBranchAction = vi.hoisted(() => vi.fn());
vi.mock("../lib/branch", () => ({ runBranchAction, listBranchSiblings: vi.fn(async () => []) }));

const setup = () => {
  const report = vi.fn<(kind: string, retry: () => void) => void>();
  const clear = vi.fn<(kind: string) => void>();
  const hook = renderHook(() =>
    useRewrite({
      characterId: "a",
      conversationId: { current: "conversation-a" },
      bubbles: { current: [] },
      reload: async () => {},
      regenerate: async () => {},
      report,
      clear,
    }),
  );
  return { hook, report, clear };
};

beforeEach(() => {
  runBranchAction.mockReset();
  runBranchAction.mockRejectedValue(new Error("500"));
});
afterEach(cleanup);

describe("useRewrite の失敗の札", () => {
  it.each([["start"], ["cancel"]] as const)("%s で書き直しの失敗を消す", (operation) => {
    const { hook, clear } = setup();
    act(() => {
      if (operation === "start") hook.result.current.start(1, "本文");
      else hook.result.current.cancel();
    });
    expect(clear).toHaveBeenCalledWith("fork");
    expect(clear).toHaveBeenCalledWith("rewrite");
  });

  it("別の発言を開いた後の再試行は送らない", async () => {
    const { hook, report } = setup();
    act(() => hook.result.current.start(1, "1つめ"));
    await act(() => hook.result.current.commit(false));
    const retry = report.mock.calls[0]![1];
    act(() => hook.result.current.start(2, "2つめ"));
    await act(async () => retry());
    expect(runBranchAction).toHaveBeenCalledTimes(1);
  });

  it("同じ発言の再試行は、直した文で送る", async () => {
    const { hook, report } = setup();
    act(() => hook.result.current.start(1, "1つめ"));
    await act(() => hook.result.current.commit(false));
    act(() => hook.result.current.change("直した文"));
    await act(async () => report.mock.calls[0]![1]());
    expect(runBranchAction).toHaveBeenLastCalledWith("a", "conversation-a", {
      action: "rewrite",
      turn: 1,
      content: "直した文",
    });
  });
});
