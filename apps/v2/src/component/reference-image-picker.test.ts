import { afterEach, describe, expect, it, vi } from "vitest";

import { readReferenceImage, REFERENCE_IMAGE_MAX_BYTES } from "./reference-image-picker";

const fileOf = (type: string, size?: number): File => {
  const file = new File(["abc"], "a.png", { type });
  if (size !== undefined) Object.defineProperty(file, "size", { value: size });
  return file;
};

describe("readReferenceImage", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("対応外の種類は読み込まずに理由を返す", async () => {
    await expect(readReferenceImage(fileOf("image/gif"))).resolves.toEqual({
      ok: false,
      message: "PNG・JPEG・WebP の画像を選んでください。",
    });
  });

  it("ちょうど4MBは通り、1バイト超えると理由を返す", async () => {
    const atLimit = await readReferenceImage(fileOf("image/png", REFERENCE_IMAGE_MAX_BYTES));
    expect(atLimit.ok).toBe(true);
    await expect(
      readReferenceImage(fileOf("image/png", REFERENCE_IMAGE_MAX_BYTES + 1)),
    ).resolves.toEqual({ ok: false, message: "画像は4MB以内のものを選んでください。" });
  });

  it("読み込めた画像は data URL の頭を除いた base64 を返す", async () => {
    const result = await readReferenceImage(fileOf("image/png"));
    expect(result).toMatchObject({
      ok: true,
      value: { name: "a.png", mediaType: "image/png", data: btoa("abc") },
    });
  });

  it("FileReader が失敗した時は理由を返す", async () => {
    class FailingReader {
      onerror: (() => void) | null = null;
      onload: (() => void) | null = null;
      readAsDataURL() {
        queueMicrotask(() => this.onerror?.());
      }
    }
    vi.stubGlobal("FileReader", FailingReader);
    await expect(readReferenceImage(fileOf("image/png"))).resolves.toEqual({
      ok: false,
      message: "画像を読み込めませんでした。",
    });
  });

  it("data URL にコンマが無い結果は読み込み失敗として扱う", async () => {
    class OddReader {
      onerror: (() => void) | null = null;
      onload: (() => void) | null = null;
      result = "nocomma";
      readAsDataURL() {
        queueMicrotask(() => this.onload?.());
      }
    }
    vi.stubGlobal("FileReader", OddReader);
    await expect(readReferenceImage(fileOf("image/png"))).resolves.toEqual({
      ok: false,
      message: "画像を読み込めませんでした。",
    });
  });
});
