// 公開の切り替えは編集画面の「ほか」の節に置くので、素の灰色のボタンにしない（KIT 6.6 の面の副ボタン）。
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { PublishToggle } from "./publish-toggle";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("PublishToggle", () => {
  it("面の副ボタンの形で出す", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({ published: false })),
    );
    render(<PublishToggle characterId="c1" />);
    expect(await screen.findByRole("button", { name: "公開する" })).toHaveClass("v2-edit-surface");
  });
});
