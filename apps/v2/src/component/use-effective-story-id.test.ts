import { act, renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { useEffectiveStoryId } from "./use-effective-story-id";

describe("useEffectiveStoryId", () => {
  it("履歴を読む前はURLのstoryIdを使い、story無しと読んだ後はURLへ戻さない", () => {
    const { result } = renderHook(() => useEffectiveStoryId("story-from-url"));

    expect(result.current.effectiveStoryId).toBe("story-from-url");

    act(() => result.current.setLinkedStoryId(null));

    expect(result.current.effectiveStoryId).toBeNull();
  });

  it("履歴のstoryIdを読んだ後はURLよりDBの結び付きを使う", () => {
    const { result } = renderHook(() => useEffectiveStoryId("story-from-url"));

    act(() => result.current.setLinkedStoryId("story-from-db"));

    expect(result.current.effectiveStoryId).toBe("story-from-db");
  });
});
