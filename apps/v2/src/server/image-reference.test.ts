// @vitest-environment node
import { describe, expect, it } from "vitest";

import {
  REFERENCE_IMAGE_MAX_BYTES,
  verifyReferenceImage,
  type ReferenceImage,
} from "./image-reference";

const encode = (bytes: number[]): string => btoa(String.fromCharCode(...bytes));

const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const JPEG = [0xff, 0xd8, 0xff];

describe("verifyReferenceImage", () => {
  it("申告の種類と先頭の署名が合えば base64 をそのまま返す", () => {
    const data = encode([...PNG, 1, 2, 3]);
    expect(verifyReferenceImage({ mediaType: "image/png", data })).toBe(data);
  });

  it("WebP は先頭の RIFF と 8 バイト目からの WEBP の両方を見る", () => {
    const riffOnly = encode([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x41, 0x56, 0x49, 0x20]);
    const webp = encode([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50]);
    expect(verifyReferenceImage({ mediaType: "image/webp", data: riffOnly })).toBeNull();
    expect(verifyReferenceImage({ mediaType: "image/webp", data: webp })).toBe(webp);
  });

  it("PNG は8バイトの署名がそろわないと弾く（先頭4バイトだけ・途中で切れたもの）", () => {
    const fourOnly = encode([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4, 5]);
    const truncated = encode([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a]);
    expect(verifyReferenceImage({ mediaType: "image/png", data: fourOnly })).toBeNull();
    expect(verifyReferenceImage({ mediaType: "image/png", data: truncated })).toBeNull();
  });

  it("種類を偽ったファイルは弾く", () => {
    const image: ReferenceImage = { mediaType: "image/png", data: encode([...JPEG, 1, 2]) };
    expect(verifyReferenceImage(image)).toBeNull();
  });

  it("復号後の上限ちょうどは通り、1 バイト超えると弾く", () => {
    const body = (size: number): string => {
      const bytes = new Uint8Array(size);
      bytes.set(PNG);
      let binary = "";
      for (let offset = 0; offset < bytes.length; offset += 0x8000) {
        binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
      }
      return btoa(binary);
    };
    expect(
      verifyReferenceImage({ mediaType: "image/png", data: body(REFERENCE_IMAGE_MAX_BYTES) }),
    ).not.toBeNull();
    expect(
      verifyReferenceImage({ mediaType: "image/png", data: body(REFERENCE_IMAGE_MAX_BYTES + 1) }),
    ).toBeNull();
  });
});
