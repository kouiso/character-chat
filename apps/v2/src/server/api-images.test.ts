// RIT-183: 画像生成パラメータ露出の API 面の確かめ — Body の validation と
// 指定値が generateConversationImage へそのまま渡ることを見る。
// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

import type * as ImageGen from "./image-generation";

const platform = vi.hoisted(() => ({ env: {} as Record<string, unknown> }));
const generate = vi.hoisted(() => vi.fn());

vi.mock("./platform", () => ({ getPlatform: async () => platform }));
vi.mock("./image-generation", async (importOriginal) => ({
  ...(await importOriginal<typeof ImageGen>()),
  generateConversationImage: generate,
}));

const { handleImageRequest } = await import("./api-images");
const { MinorContentError } = await import("./minor-guard");

const post = (body: Record<string, unknown>) =>
  handleImageRequest(
    "char-1",
    new Request("https://example.com/api/chat/char-1/images", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  );

describe("handleImageRequest の 18 歳未満の確認", () => {
  it("違反は 422 にする", async () => {
    generate.mockRejectedValue(new MinorContentError("17歳"));
    expect((await post({ conversationId: "conv-1" })).status).toBe(422);
  });
});

describe("handleImageRequest", () => {
  beforeEach(() => {
    generate.mockReset();
    generate.mockResolvedValue({
      ok: true,
      messageId: "m1",
      imageUrl: "/api/media/m1",
      generationId: "g1",
    });
  });

  it("指定したパラメータが生成呼び出しへそのまま渡る", async () => {
    const response = await post({
      conversationId: "conv-1",
      cfg: 9,
      seed: 42,
      negativePrompt: "monochrome",
      width: 1024,
      height: 768,
      strength: 0.4,
    });
    expect(response.status).toBe(200);
    expect(generate).toHaveBeenCalledWith({
      env: platform.env,
      characterId: "char-1",
      conversationId: "conv-1",
      params: {
        cfg: 9,
        seed: 42,
        negativePrompt: "monochrome",
        width: 1024,
        height: 768,
        strength: 0.4,
      },
    });
  });

  it("i2i の参照元・依頼文が生成呼び出しへ渡る（RIT-184）", async () => {
    const response = await post({
      conversationId: "conv-1",
      sourceMessageId: "msg-9",
      instruction: "怒った顔",
      strength: 0.6,
    });
    expect(response.status).toBe(200);
    expect(generate).toHaveBeenCalledWith({
      env: platform.env,
      characterId: "char-1",
      conversationId: "conv-1",
      params: { strength: 0.6 },
      sourceMessageId: "msg-9",
      instruction: "怒った顔",
    });
  });

  it("未指定なら params は空のまま渡る（既定値は生成側で倒す）", async () => {
    const response = await post({ conversationId: "conv-1" });
    expect(response.status).toBe(200);
    expect(generate).toHaveBeenCalledWith({
      env: platform.env,
      characterId: "char-1",
      conversationId: "conv-1",
      params: {},
    });
  });

  it.each([
    ["cfg 範囲外", { cfg: 0 }],
    ["cfg 上限超え", { cfg: 31 }],
    ["seed 負数", { seed: -1 }],
    ["width 範囲外", { width: 256 }],
    ["width が 8 の倍数でない", { width: 833 }],
    ["height 上限超え", { height: 4096 }],
    ["strength 範囲外", { strength: 1.5 }],
    ["negativePrompt 長すぎ", { negativePrompt: "a".repeat(1025) }],
    ["instruction 長すぎ", { instruction: "a".repeat(501) }],
    ["sourceMessageId 空", { sourceMessageId: "" }],
  ])("異常値は 400: %s", async (_label, extra) => {
    const response = await post({ conversationId: "conv-1", ...extra });
    expect(response.status).toBe(400);
    expect(generate).not.toHaveBeenCalled();
  });

  const encode = (bytes: number[]): string => btoa(String.fromCharCode(...bytes));
  const PNG = encode([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2]);
  const JPEG = encode([0xff, 0xd8, 0xff, 0xe0, 1, 2]);
  const WEBP = encode([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50]);

  it.each([
    ["image/png", PNG],
    ["image/jpeg", JPEG],
    ["image/webp", WEBP],
  ])("上げた参照画像（%s）が検査済みの base64 で生成呼び出しへ渡る", async (mediaType, data) => {
    const response = await post({
      conversationId: "conv-1",
      instruction: "夕方の窓辺",
      referenceImage: { mediaType, data },
    });
    expect(response.status).toBe(200);
    expect(generate).toHaveBeenCalledWith(
      expect.objectContaining({
        referenceImageBase64: data,
        sourceMessageId: undefined,
        instruction: "夕方の窓辺",
      }),
    );
  });

  it.each([
    ["種類を偽った中身", { mediaType: "image/png", data: JPEG }],
    ["base64 でない文字", { mediaType: "image/png", data: "not base64!" }],
    ["対応外の種類", { mediaType: "image/gif", data: PNG }],
    ["空", { mediaType: "image/png", data: "" }],
    ["上限超え", { mediaType: "image/png", data: "A".repeat(5_600_000) }],
  ])("参照画像が不正なら 400 で生成へ進まない: %s", async (_label, referenceImage) => {
    const response = await post({ conversationId: "conv-1", referenceImage });
    expect(response.status).toBe(400);
    expect(generate).not.toHaveBeenCalled();
  });

  it("参照画像と会話内の参照元は同時に指定できない", async () => {
    const response = await post({
      conversationId: "conv-1",
      sourceMessageId: "msg-9",
      referenceImage: { mediaType: "image/png", data: PNG },
    });
    expect(response.status).toBe(400);
    expect(generate).not.toHaveBeenCalled();
  });
});
