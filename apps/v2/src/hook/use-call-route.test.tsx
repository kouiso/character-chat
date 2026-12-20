// 通話の画面の開閉と URL の印。押してから URL が変わるまでの描画で押した記録が消えると、
// 「通話」を押しても画面が開かずに印まで消える（#498 のレビューで見つかった）。
import { act, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { useCallRoute } from "./use-call-route";

const setup = (initialCall: boolean) => {
  const push = vi.fn();
  const strip = vi.fn();
  const back = vi.fn();
  const view = renderHook(({ call }) => useCallRoute({ call, push, strip, back }), {
    initialProps: { call: initialCall },
  });
  return { view, push, strip, back };
};

describe("通話の画面と URL の印", () => {
  it("押すと、URL が変わるまでの描画を挟んでも開く", () => {
    const { view, push, strip } = setup(false);
    act(() => {
      view.result.current.openCall();
    });
    expect(push).toHaveBeenCalledTimes(1);
    // router の読み込みが終わる前の描画（印はまだ無い）。
    view.rerender({ call: false });
    expect(view.result.current.open).toBe(false);
    // 印が付いた。
    view.rerender({ call: true });
    expect(view.result.current.open).toBe(true);
    expect(strip).not.toHaveBeenCalled();
  });

  it("押さずに印の付いた URL を開いた時は重ねず、印を消す", () => {
    const { view, strip } = setup(true);
    expect(view.result.current.open).toBe(false);
    expect(strip).toHaveBeenCalledTimes(1);
  });

  it("戻る操作で印が外れたら閉じ、進む操作で印が戻っても開かない", () => {
    const { view, strip, back } = setup(false);
    act(() => {
      view.result.current.openCall();
    });
    view.rerender({ call: true });
    view.result.current.closeCall();
    expect(back).toHaveBeenCalledTimes(1);
    view.rerender({ call: false });
    expect(view.result.current.open).toBe(false);
    view.rerender({ call: true });
    expect(view.result.current.open).toBe(false);
    expect(strip).toHaveBeenCalledTimes(1);
  });
});
