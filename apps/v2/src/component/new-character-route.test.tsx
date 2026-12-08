import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  initialNameFromSearch,
  newCharacterSearchSchema,
  NewCharacterPage,
} from "../routes/characters/new";

vi.mock("../server/character-editor-identity", () => ({
  readCharacterEditorIdentity: async () => ({ ownerUserId: "local" }),
}));

Object.defineProperty(window, "scrollTo", { value: vi.fn(), writable: true });

afterEach(() => {
  cleanup();
  localStorage.clear();
});

describe("/characters/new validateSearch", () => {
  it("80字の名前はそのまま検索パラメータへ残す", () => {
    const name = "あ".repeat(80);
    expect(newCharacterSearchSchema.parse({ name })).toEqual({ name });
    expect(initialNameFromSearch(name)).toBe(name);
  });

  it("81字以上でも画面が開く形へ落とし、initialName は先頭80字にする", () => {
    const name = `${"あ".repeat(80)}い`;
    expect(newCharacterSearchSchema.parse({ name })).toEqual({ name });
    expect(initialNameFromSearch(name)).toBe("あ".repeat(80));
  });

  it("zod と同じUTF-16の80字を超える絵文字は surrogate pair を裂かず落とす", () => {
    const name = `${"あ".repeat(79)}😀`;
    expect(initialNameFromSearch(name)).toBe("あ".repeat(79));
  });

  it("ちょうどUTF-16の80字になる絵文字は残す", () => {
    const name = `${"あ".repeat(78)}😀`;
    expect(initialNameFromSearch(name)).toBe(name);
  });
});

describe("/characters/new の配線", () => {
  it("81字の検索語から開くとフォームの名前へ先頭80字を入れる", async () => {
    const root = createRootRoute({ component: () => <Outlet /> });
    const route = createRoute({
      getParentRoute: () => root,
      path: "/characters/new",
      validateSearch: newCharacterSearchSchema,
      loader: () => ({ ownerUserId: "local" }),
      component: NewCharacterPage,
    });
    const router = createRouter({
      routeTree: root.addChildren([route]),
      history: createMemoryHistory({
        initialEntries: [`/characters/new?name=${encodeURIComponent(`${"あ".repeat(80)}い`)}`],
      }),
    });
    render(<RouterProvider router={router} />);

    expect(await screen.findByLabelText("名前")).toHaveValue("あ".repeat(80));
  });
});
