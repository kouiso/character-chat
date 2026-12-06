import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ForeshadowPanel } from "./foreshadow-panel";

const foreshadow = {
  id: "f1",
  storyId: "s1",
  hint: "匂わせ",
  condition: "約束に触れた",
  reveal: "真相",
  ord: 0,
  createdAt: 1,
  updatedAt: 1,
};

const jsonResponse = (body: unknown) =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json" },
  });

const installFetch = () => {
  const calls: { url: string; method: string }[] = [];
  let unlocked = false;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = `${input}`;
      const method = init?.method ?? "GET";
      calls.push({ url, method });
      if (method === "POST") unlocked = true;
      if (method === "DELETE") unlocked = false;
      if (url.endsWith("/foreshadows")) return jsonResponse([foreshadow]);
      return jsonResponse(
        unlocked
          ? [{ foreshadowId: "f1", unlockedTurn: 3, unlockedBy: "manual" }]
          : [],
      );
    }),
  );
  return calls;
};

describe("ForeshadowPanel", () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("解放前は真相を隠し、手で解放・取り消しできる", async () => {
    const calls = installFetch();
    render(
      <ForeshadowPanel storyId="s1" getConversationId={() => "c1"} reloadSignal="1" />,
    );

    expect(await screen.findByText("匂わせ")).toBeInTheDocument();
    expect(screen.queryByText("真相")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "手で解放" }));
    expect(calls.some((call) => call.method === "POST")).toBe(true);
    expect(await screen.findByText("真相")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "解放を取り消す" }));
    expect(calls.some((call) => call.method === "DELETE")).toBe(true);
    expect(await screen.findByText("解放条件: 約束に触れた")).toBeInTheDocument();
    expect(screen.queryByText("真相")).not.toBeInTheDocument();
  });
});
