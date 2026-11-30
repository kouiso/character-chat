// @vitest-environment node
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const root = join(import.meta.dirname, "..");
const notices = readFileSync(join(root, "THIRD_PARTY_NOTICES.md"), "utf8");

// MIT は複製物に著作権表示と許諾文を同梱する条件なので、取り込んだ skill ごとに出典の表示が残っているかを見張る
const vendored = [
  { skill: "ai-engineer", copyright: "Copyright (c) 2026 Antigravity User" },
  { skill: "rag-implementation", copyright: "Copyright (c) 2024 Seth Hobson" },
  { skill: "hybrid-search-implementation", copyright: "Copyright (c) 2024 Seth Hobson" },
];

describe("THIRD_PARTY_NOTICES.md", () => {
  it.each(vendored)("$skill の著作権表示と許諾文を同梱している", ({ skill, copyright }) => {
    expect(existsSync(join(root, ".claude/skills", skill, "SKILL.md"))).toBe(true);
    expect(notices).toContain(`\`${skill}\``);
    expect(notices).toContain(copyright);
  });

  it("MIT の許諾文を出典の数だけ含む", () => {
    const count = notices.split("Permission is hereby granted, free of charge").length - 1;
    expect(count).toBe(2);
  });
});
