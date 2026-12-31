import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { CharCount } from "./char-count";

describe("CharCount", () => {
  afterEach(cleanup);

  it("1 行の欄は上限の 8 割を超えるまで出さない", () => {
    const { container } = render(<CharCount label="名前" count={32} max={40} />);
    expect(container.textContent).toBe("");
  });

  it("複数行の欄はいつも M / N を出す", () => {
    render(<CharCount label="こだわり" count={17} max={2000} multiline />);
    expect(screen.getByText("17 / 2,000")).toBeInTheDocument();
  });

  it("超えたら上限と今の数の文を出す", () => {
    const { container } = render(<CharCount label="こだわり" count={1001} max={1000} />);
    expect(container.textContent).toContain("こだわりは 1,000 文字までです。いま 1,001 文字です。");
    expect(container.textContent).toContain("1,001 / 1,000");
  });

  it("数えに板の読み上げ名を付け、超えた時は文と数えの前に絵を置く", () => {
    const { container } = render(<CharCount label="こだわり" count={1001} max={1000} />);
    expect(
      screen.getByRole("img", { name: "1,001 文字。上限は 1,000 文字。超えています" }),
    ).toBeInTheDocument();
    expect(container.querySelectorAll("svg")).toHaveLength(2);
    expect(container.textContent).not.toContain("!");
  });
});
