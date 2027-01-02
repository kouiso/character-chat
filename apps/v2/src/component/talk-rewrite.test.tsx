import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { MAX_MESSAGE_LENGTH } from "../lib/chat-limits";

import { RewriteEditor } from "./talk-rewrite";

const original = Object.getOwnPropertyDescriptor(Element.prototype, "scrollIntoView");

afterEach(() => {
  cleanup();
  if (original) Object.defineProperty(Element.prototype, "scrollIntoView", original);
  else Reflect.deleteProperty(Element.prototype, "scrollIntoView");
});

const editor = (draft: string) => (
  <RewriteEditor
    draft={draft}
    empty={false}
    disabled={false}
    onChange={() => {}}
    onCancel={() => {}}
    onSubmit={() => {}}
  />
);

describe("RewriteEditor", () => {
  // 長すぎる注意文が増えると「書き直す」が画面の外へ押し出される。
  it("長すぎる文になった時にも、欄を画面内へ寄せ直す", () => {
    const scrollIntoView = vi.fn();
    Object.defineProperty(Element.prototype, "scrollIntoView", {
      configurable: true,
      value: scrollIntoView,
    });
    const { rerender } = render(editor("短い文"));
    expect(scrollIntoView).toHaveBeenCalledTimes(1);
    rerender(editor("あ".repeat(MAX_MESSAGE_LENGTH + 1)));
    expect(scrollIntoView).toHaveBeenCalledTimes(2);
  });
});
