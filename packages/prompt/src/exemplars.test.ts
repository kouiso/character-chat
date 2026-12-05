import { describe, expect, it } from "vitest";

import { exemplarForPhase } from "./exemplars";

import type { ScenePhase } from "./v0002";

const phases: ScenePhase[] = ["conversation", "intimate", "erotic", "climax", "afterglow"];

const tagged = (source: string, tag: "action" | "dialogue" | "inner"): string[] =>
  [...source.matchAll(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`, "g"))].map((match) => match[1]);

describe("exemplarForPhase の視点別例示（#347）", () => {
  it("first/未指定は従来例のまま、second/third では <action> だけが視点へ合わせて変わる", () => {
    for (const phase of phases) {
      const first = exemplarForPhase(phase);
      expect(exemplarForPhase(phase, "first")).toBe(first);
      for (const pov of ["second", "third"] as const) {
        const variant = exemplarForPhase(phase, pov);
        expect(variant).not.toBe(first);
        expect(tagged(variant, "dialogue")).toEqual(tagged(first, "dialogue"));
        expect(tagged(variant, "inner")).toEqual(tagged(first, "inner"));
        expect(tagged(variant, "action")).not.toEqual(tagged(first, "action"));
        expect(tagged(variant, "action").join("\n")).toContain("あなた");
      }
      expect(tagged(exemplarForPhase(phase, "third"), "action").join("\n")).toContain("彼女");
    }
  });
});
