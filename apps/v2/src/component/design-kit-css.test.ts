// @vitest-environment node
import { readFileSync } from "node:fs";

import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

describe("design kit css", () => {
  it("色の直書きがなく、追加トークンが宣言として存在する", () => {
    const kitCss = readFileSync(
      fileURLToPath(new URL("./design-kit-screen.css", import.meta.url)),
      "utf8",
    );
    const tokenCss = readFileSync(
      fileURLToPath(new URL("../design-token.css", import.meta.url)),
      "utf8",
    );

    expect(kitCss).not.toMatch(/#[0-9a-fA-F]{3,8}|\b(?:rgb|hsl|oklch|color-mix)\(/);
    for (const token of [
      "--text-display-size",
      "--space-1",
      "--height-fill-button",
      "--height-input",
      "--height-image-talk",
      "--icon-stroke",
      "--motion-sheet-open",
    ]) {
      expect(tokenCss).toMatch(new RegExp(`^\\s*${token}:\\s*`, "m"));
    }
  });

  it("絵の高さと動きの token を見本帳で使う", () => {
    const kitCss = readFileSync(
      fileURLToPath(new URL("./design-kit-screen.css", import.meta.url)),
      "utf8",
    );

    expect(kitCss).toContain("var(--height-image-talk)");
    expect(kitCss).toContain("var(--height-image-home)");
    expect(kitCss).toContain("var(--height-image-meet)");
    expect(kitCss).toContain("var(--motion-toast)");
    expect(kitCss).toContain("var(--motion-sheet-open)");
    expect(kitCss).toContain("var(--motion-reduced)");
  });
});
