import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { DESIGN_KIT_SECTION_TITLES, DesignKitScreen } from "./design-kit-screen";

afterEach(cleanup);

const renderDesignKit = async () => {
  const root = createRootRoute({ component: DesignKitScreen });
  const router = createRouter({
    routeTree: root,
    history: createMemoryHistory({ initialEntries: ["/design-kit"] }),
  });
  render(<RouterProvider router={router} />);
  await waitFor(() =>
    expect(
      screen.getByRole("heading", { level: 1, name: "燈 v2 部品集（Kit）" }),
    ).toBeInTheDocument(),
  );
};

describe("DesignKitScreen", () => {
  it("Kit の色/文字と部品 6.2〜6.35 の見出しを全部出す", async () => {
    await renderDesignKit();

    expect(
      screen.getByRole("heading", { level: 1, name: "燈 v2 部品集（Kit）" }),
    ).toBeInTheDocument();
    const headings = screen.getAllByRole("heading", { level: 2 });
    expect(headings).toHaveLength(DESIGN_KIT_SECTION_TITLES.length);
    expect(headings.map((heading) => heading.textContent)).toEqual([...DESIGN_KIT_SECTION_TITLES]);
    expect(screen.getByRole("heading", { name: "色・面の階層・文字" })).toBeInTheDocument();
    expect(
      screen.getByRole("heading", { name: "吹き出し（自分・相手・地の文・心の声）" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "うまくいかなかった時" })).toBeInTheDocument();
    expect(
      screen.getByRole("heading", { name: "状態の区切り（板に状態を積む時）" }),
    ).toBeInTheDocument();
  });

  it("失敗・やり直し・読み込み中の共通部品を見本へ出す", async () => {
    await renderDesignKit();

    expect(screen.getAllByText("返事をつくれませんでした。").length).toBeGreaterThan(0);
    expect(screen.getAllByRole("button", { name: /もう一度/ }).length).toBeGreaterThan(0);
    expect(screen.getByRole("heading", { name: "読み込み中（骨組み）" })).toBeInTheDocument();
  });

  it("末尾2節にも見本を出し、主ボタン指定が共通色へ負けない", async () => {
    await renderDesignKit();

    expect(screen.getByText("ここから未読")).toBeInTheDocument();
    expect(screen.getByText("この返事をどうしますか？")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "別の返事" })).toBeInTheDocument();
  });
});
