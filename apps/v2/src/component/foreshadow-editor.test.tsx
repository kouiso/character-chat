import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ForeshadowEditor } from "./foreshadow-editor";

type Row = {
  id: string;
  hint: string;
  condition: string;
  reveal: string;
  ord: number;
  createdAt: number;
  updatedAt: number;
};

describe("ForeshadowEditor", () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("追加・編集・削除ができ、更新と削除へ expectedUpdatedAt を送る", async () => {
    const rows: Row[] = [
      {
        id: "fs-1",
        hint: "古い手紙",
        condition: "約束に触れた時",
        reveal: "差出人は姉",
        ord: 0,
        createdAt: 1,
        updatedAt: 10,
      },
    ];
    const calls: { method: string; body: Record<string, unknown> | null }[] = [];
    const createRow = (body: Record<string, unknown> | null) => {
      rows.push({
        id: "fs-new",
        hint: String(body?.hint),
        condition: String(body?.condition),
        reveal: String(body?.reveal),
        ord: 1,
        createdAt: 2,
        updatedAt: 20,
      });
      return Response.json({ foreshadow: rows.at(-1) }, { status: 201 });
    };
    const updateRow = (body: Record<string, unknown> | null) => {
      rows[0] = {
        ...rows[0],
        hint: String(body?.hint),
        condition: String(body?.condition),
        reveal: String(body?.reveal),
        updatedAt: 11,
      };
      return Response.json({ foreshadow: rows[0] });
    };
    const respond = (method: string, body: Record<string, unknown> | null) => {
      if (method === "GET") return Response.json({ foreshadows: rows });
      if (method === "POST") return createRow(body);
      if (method === "PUT") return updateRow(body);
      rows.splice(0, 1);
      return Response.json({ deleted: true });
    };
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
        const method = init?.method ?? "GET";
        const body: Record<string, unknown> | null = init?.body
          ? JSON.parse(String(init.body))
          : null;
        calls.push({ method, body });
        return respond(method, body);
      }),
    );
    render(<ForeshadowEditor storyId="story-1" />);

    expect((await screen.findAllByDisplayValue("古い手紙")).length).toBeGreaterThan(0);

    const hintInputs = screen.getAllByLabelText("匂わせ");
    const conditionInputs = screen.getAllByLabelText("解放の条件");
    const revealInputs = screen.getAllByLabelText("明かす内容");
    fireEvent.change(hintInputs[1], { target: { value: "新しい手紙" } });
    fireEvent.click(screen.getAllByRole("button", { name: "保存" })[0]);
    await waitFor(() =>
      expect(calls).toContainEqual({
        method: "PUT",
        body: expect.objectContaining({ hint: "新しい手紙", expectedUpdatedAt: 10 }),
      }),
    );

    fireEvent.change(hintInputs[0], { target: { value: "赤い靴" } });
    fireEvent.change(conditionInputs[0], { target: { value: "靴を見た時" } });
    fireEvent.change(revealInputs[0], { target: { value: "持ち主は本人" } });
    fireEvent.click(screen.getByRole("button", { name: "伏線を追加" }));
    await waitFor(() =>
      expect(calls).toContainEqual({
        method: "POST",
        body: { hint: "赤い靴", condition: "靴を見た時", reveal: "持ち主は本人" },
      }),
    );
    expect(await screen.findByDisplayValue("赤い靴")).toBeInTheDocument();

    const deleteButtons = screen.getAllByRole("button", { name: "削除" });
    fireEvent.click(deleteButtons[0]);
    fireEvent.click(screen.getAllByRole("button", { name: "本当に削除" })[0]);
    await waitFor(() =>
      expect(calls).toContainEqual({ method: "DELETE", body: { expectedUpdatedAt: 11 } }),
    );
    await waitFor(() => expect(screen.queryByDisplayValue("新しい手紙")).not.toBeInTheDocument());
  });
});
