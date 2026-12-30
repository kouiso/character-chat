// @vitest-environment node
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

describe("screen state css", () => {
  it("タブのある内側画面でも再試行のボタンがタブへ隠れない", () => {
    const css = readFileSync(fileURLToPath(new URL("./screen-state.css", import.meta.url)), "utf8");

    expect(css).toMatch(
      /body:has\(\.v2-tabbar\)\s+\.v2-screen-block--inner\s*\{[^}]*padding-bottom:\s*calc\(var\(--tab-bar-total\)\s*\+\s*16px\)/s,
    );
  });
});
