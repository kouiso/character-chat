import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { NewCharacterCard } from "./new-character-card";

vi.mock("@tanstack/react-router", () => ({
  Link: ({ children, to, ...props }: { children: React.ReactNode; to: string }) => (
    <a href={to} {...props}>
      {children}
    </a>
  ),
}));

afterEach(() => {
  cleanup();
});

describe("NewCharacterCard（板 Create の新しい子をつくる）", () => {
  it("題と案内の文は板どおりで、「つくる」はキャラをつくる画面へ送る", () => {
    render(<NewCharacterCard />);
    expect(screen.getByText("新しい子をつくる")).toBeTruthy();
    expect(screen.getByText("ひとことで、あとはおまかせ。")).toBeTruthy();
    expect(screen.getByRole("link", { name: /キャラをつくる画面へ進む/ })).toHaveAttribute(
      "href",
      "/characters/create",
    );
  });
});
