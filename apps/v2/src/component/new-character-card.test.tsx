import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { characterDraftKey } from "../lib/character-draft";

import { NewCharacterCard } from "./new-character-card";

const navigate = vi.fn();
vi.mock("@tanstack/react-router", () => ({
  Link: ({ children, to }: { children: React.ReactNode; to: string }) => (
    <a href={to}>{children}</a>
  ),
  useNavigate: () => navigate,
}));

afterEach(() => {
  cleanup();
  localStorage.clear();
  navigate.mockReset();
  vi.unstubAllGlobals();
});

describe("NewCharacterCard", () => {
  it("所有者が分からない間はおまかせを出さず、こだわっての入口だけ残す", () => {
    render(<NewCharacterCard ownerUserId={null} hasDraft={false} />);
    expect(screen.queryByLabelText("どんな子？")).toBeNull();
    expect(screen.getByRole("link", { name: /こだわってつくる/ })).toHaveAttribute(
      "href",
      "/characters/new",
    );
  });

  it("つくりかけがあれば置き換わると伝える", () => {
    render(<NewCharacterCard ownerUserId="u" hasDraft />);
    expect(screen.getByText(/置き換わります/)).toBeInTheDocument();
  });

  it("成功したら所有者の下書きへ書いて /characters/new へ移る", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        Response.json({
          draft: { name: "ミナト", bio: "", personality: "人", speechStyle: "口", greeting: "や" },
        }),
      ),
    );
    render(<NewCharacterCard ownerUserId="u" hasDraft={false} />);
    fireEvent.change(screen.getByLabelText("どんな子？"), { target: { value: "猫" } });
    fireEvent.click(screen.getByRole("button", { name: /おまかせでつくる/ }));
    await waitFor(() => expect(navigate).toHaveBeenCalledWith({ to: "/characters/new" }));
    expect(localStorage.getItem(characterDraftKey("u"))).toContain("ミナト");
  });
});
