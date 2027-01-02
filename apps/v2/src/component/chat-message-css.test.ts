// @vitest-environment node
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

const css = readFileSync(
  path.join(path.dirname(fileURLToPath(import.meta.url)), "chat-message.css"),
  "utf8",
);

describe("心の声の開閉の印", () => {
  // 板の心の声の札には印が無い。たたんだ時だけ、開き直す場所の印を残す。
  it("開いている時は「▾」を出さず、たたんだ時の「▸」は残す", () => {
    expect(css).not.toContain("▾");
    expect(css).toMatch(/\.v2-inner-toggle\[aria-expanded="false"\]::after\s*{\s*content: "▸";/);
  });
});
