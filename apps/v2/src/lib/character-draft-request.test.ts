import { afterEach, describe, expect, it, vi } from "vitest";

import { requestCharacterDraft } from "./character-draft-request";

const draft = {
  name: "ミナト",
  bio: "紹介",
  personality: "人格",
  speechStyle: "口調",
  greeting: "ひとこと",
};

afterEach(() => vi.unstubAllGlobals());

const respond = (response: Response) => vi.stubGlobal("fetch", vi.fn().mockResolvedValue(response));

describe("requestCharacterDraft", () => {
  it("成功時は下書きを返す", async () => {
    respond(Response.json({ draft }));
    await expect(requestCharacterDraft("猫")).resolves.toEqual({ ok: true, draft });
  });

  it("400 はサーバの文言をそのまま返す", async () => {
    respond(
      Response.json({ message: "キーワードを1〜200字で入力してください。" }, { status: 400 }),
    );
    await expect(requestCharacterDraft("猫")).resolves.toEqual({
      ok: false,
      message: "キーワードを1〜200字で入力してください。",
    });
  });

  it("400 でも message が壊れていれば定型文にする", async () => {
    respond(Response.json({ message: 1 }, { status: 400 }));
    const result = await requestCharacterDraft("猫");
    expect(result).toMatchObject({ ok: false });
    expect(result.ok === false && result.message).toContain("もう一度");
  });

  it("502 はサーバの文言を見せず定型文にする", async () => {
    respond(Response.json({ message: "内部の事情" }, { status: 502 }));
    const result = await requestCharacterDraft("猫");
    expect(result.ok === false && result.message).not.toContain("内部の事情");
  });

  it("200 でも項目が欠けた形なら失敗にして、空欄の下書きへ進ませない", async () => {
    respond(Response.json({ draft: { name: "ミナト" } }));
    expect(await requestCharacterDraft("猫")).toMatchObject({ ok: false });
  });

  it("200 でも JSON でない本文なら失敗にする", async () => {
    respond(new Response("<html>", { status: 200 }));
    expect(await requestCharacterDraft("猫")).toMatchObject({ ok: false });
  });

  it("通信が落ちたら失敗にして、例外を投げない", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("offline")));
    expect(await requestCharacterDraft("猫")).toMatchObject({ ok: false });
  });

  it("中断されたら失敗として返す", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new DOMException("aborted", "AbortError")));
    expect(await requestCharacterDraft("猫", new AbortController().signal)).toMatchObject({
      ok: false,
    });
  });
});
