import { describe, expect, it } from "vitest";

import { TONES } from "@v2/judge";

import { applyToneDelta } from "./tts-tone";

describe("applyToneDelta（RIT-212 NFR-4）", () => {
  it("どの調子も、どの端の声に当てても範囲を出ない", () => {
    const edges = [
      { speedScale: 0.5, pitchScale: -0.15, intonationScale: 0 },
      { speedScale: 2, pitchScale: 0.15, intonationScale: 2 },
      { speedScale: 1.95, pitchScale: 0.14, intonationScale: 1.9 },
    ];
    for (const scales of edges) {
      for (const tone of TONES) {
        const applied = applyToneDelta(scales, tone);
        expect(applied.speedScale).toBeGreaterThanOrEqual(0.5);
        expect(applied.speedScale).toBeLessThanOrEqual(2);
        expect(applied.pitchScale).toBeGreaterThanOrEqual(-0.15);
        expect(applied.pitchScale).toBeLessThanOrEqual(0.15);
        expect(applied.intonationScale).toBeGreaterThanOrEqual(0);
        expect(applied.intonationScale).toBeLessThanOrEqual(2);
      }
    }
  });

  it("速さ 1.95 の声に fun を当てると 2.0 で止まる", () => {
    expect(applyToneDelta({ speedScale: 1.95, pitchScale: 0, intonationScale: 1 }, "fun")).toEqual({
      speedScale: 2,
      pitchScale: 0.03,
      intonationScale: 1.2,
    });
  });

  it("調子無しは値を変えない", () => {
    const scales = { speedScale: 1.1, pitchScale: 0.03, intonationScale: 1.15 };
    expect(applyToneDelta(scales, undefined)).toEqual(scales);
  });
});
