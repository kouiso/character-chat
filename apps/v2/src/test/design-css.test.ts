// 色は design-token.css の値だけを使う。既にある直書きは増やさん（減らしたら数を下げる）。
import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

const DIR = resolve(__dirname, "../component");
const LITERAL = /#[0-9a-fA-F]{3,8}\b|\b(?:rgb|rgba|hsl|hsla|oklch)\(/g;
const BASELINE: Record<string, number> = {
  "profile-screen.css": 7,
  "talk-screen.css": 5,
  "voice-screen.css": 2,
  "voice-status-bar.css": 16,
};

describe("画面の CSS の色", () => {
  it.each(readdirSync(DIR).filter((name) => name.endsWith(".css")))("%s", (name) => {
    const css = readFileSync(resolve(DIR, name), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
    expect(css.match(LITERAL)?.length ?? 0).toBeLessThanOrEqual(BASELINE[name] ?? 0);
  });
});
