import { afterEach, describe, expect, it, vi } from "vitest";

import { CharacterRequestError, requestCharacter, savedCharacterSchema } from "./character-editor";

describe("character editor API errors", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("keeps the server guidance for a rejected save", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json(
          { message: "選んだ顔の画像が見つかりません。画像を選び直してください。" },
          { status: 409 },
        ),
      ),
    );

    const error = await requestCharacter("/api/characters", savedCharacterSchema, {
      method: "POST",
      body: "{}",
    }).catch((cause: unknown) => cause);
    expect(error).toBeInstanceOf(CharacterRequestError);
    if (!(error instanceof CharacterRequestError)) throw new Error("request error missing");
    expect(error.message).toContain("画像を選び直してください");
    expect(error.status).toBe(409);
  });

  it("falls back to the generic guidance when the error body is not json", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("not json", { status: 409 })),
    );

    const error = await requestCharacter("/api/characters", savedCharacterSchema, {
      method: "POST",
      body: "{}",
    }).catch((cause: unknown) => cause);
    if (!(error instanceof CharacterRequestError)) throw new Error("request error missing");
    expect(error.message).toContain("最新の内容を読み直して");
  });
});
