import { afterEach, describe, expect, it, vi } from "vitest";

import { parsePartialDraft, streamCharacterDraft } from "./character-draft-request";

afterEach(() => vi.unstubAllGlobals());

describe("parsePartialDraft", () => {
  it("閉じた欄と書きかけの欄を分けて読む", () => {
    const partial = parsePartialDraft(
      '{"name":"さ\\"く","tags":["花","雨"],"personality":"明るい\\n子","prologue":"火曜の\\',
    );
    expect(partial.fields).toEqual({
      name: 'さ"く',
      tags: ["花", "雨"],
      personality: "明るい\n子",
      prologue: "火曜の",
    });
    expect([...partial.done]).toEqual(["name", "personality", "tags"]);
  });
});

describe("streamCharacterDraft", () => {
  const reply = (body: string, status = 200) =>
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(body, { status })),
    );
  const run = () =>
    streamCharacterDraft({ keywords: "" }, new AbortController().signal, () => undefined);

  it("完了の印が無いまま終われば、途中で止まった扱い", async () => {
    reply(`${JSON.stringify({ type: "delta", text: '{"name":"ハル"' })}\n`);
    expect((await run()).kind).toBe("interrupted");
  });

  it("何も届かなければ、つくれなかった扱い", async () => {
    reply("");
    expect(await run()).toEqual({ kind: "failed" });
  });

  it("422 の理由は画面へ渡す", async () => {
    reply(JSON.stringify({ message: "理由" }), 422);
    expect(await run()).toEqual({ kind: "failed", message: "理由" });
  });
});
