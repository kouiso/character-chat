import { readFileSync } from "node:fs";

import { resolve } from "node:path";

import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { DesignKitScreen } from "./design-kit-screen";

afterEach(cleanup);

describe("DesignKitScreen", () => {
  it("Kit の色/文字と部品 6.2〜6.35 の見出しを全部出す", () => {
    render(<DesignKitScreen />);

    expect(
      screen.getByRole("heading", { level: 1, name: "燈 v2 部品集（Kit）" }),
    ).toBeInTheDocument();
    expect(screen.getAllByRole("heading", { level: 2 })).toHaveLength(35);
    expect(screen.getByRole("heading", { name: "色・面の階層・文字" })).toBeInTheDocument();
    expect(
      screen.getByRole("heading", { name: "吹き出し（自分・相手・地の文・心の声）" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "うまくいかなかった時" })).toBeInTheDocument();
    expect(
      screen.getByRole("heading", { name: "状態の区切り（板に状態を積む時）" }),
    ).toBeInTheDocument();
  });

  it("失敗・やり直し・読み込み中の共通部品を見本へ出す", () => {
    render(<DesignKitScreen />);

    expect(screen.getAllByText("返事をつくれませんでした。").length).toBeGreaterThan(0);
    expect(screen.getAllByRole("button", { name: /もう一度/ }).length).toBeGreaterThan(0);
    expect(screen.getByRole("heading", { name: "読み込み中（骨組み）" })).toBeInTheDocument();
  });

  it("Kit 側の CSS に色の直書きがなく、追加トークンが唯一のトークン源にある", () => {
    const kitCss = readFileSync(
      resolve(process.cwd(), "src/component/design-kit-screen.css"),
      "utf8",
    );
    const tokenCss = readFileSync(resolve(process.cwd(), "src/design-token.css"), "utf8");

    expect(kitCss).not.toMatch(/#[0-9a-fA-F]{3,8}/);
    for (const token of [
      "--text-display-size",
      "--space-1",
      "--height-fill-button",
      "--height-input",
      "--height-image-talk",
      "--icon-stroke",
      "--motion-sheet-open",
    ]) {
      expect(tokenCss).toContain(token);
    }
  });
});
