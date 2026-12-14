import { existsSync, readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

const workflow = readFileSync(".github/workflows/migrate-d1.yml", "utf8");
const bookmarkCommand = "wrangler d1 time-travel info adult-ai-db";
const applyCommand = "wrangler d1 migrations apply adult-ai-db --remote";

describe("migrate-d1 workflow", () => {
  it("apply の前に Time Travel bookmark を記録する", () => {
    const bookmarkIndex = workflow.indexOf(bookmarkCommand);
    const applyIndex = workflow.indexOf(applyCommand);

    expect(bookmarkIndex).toBeGreaterThanOrEqual(0);
    expect(applyIndex).toBeGreaterThanOrEqual(0);
    expect(bookmarkIndex).toBeLessThan(applyIndex);
  });

  it("bookmark 取得に失敗した時は apply へ進まない", () => {
    const bookmarkStep = workflow.match(
      /- name: Record D1 Time Travel bookmark\n(?<body>[\s\S]*?)(?=\n\s+- name:|\n\s*$)/,
    );

    expect(bookmarkStep?.groups?.body).toBeTruthy();
    expect(bookmarkStep?.groups?.body).not.toContain("continue-on-error: true");
    expect(bookmarkStep?.groups?.body).not.toContain("|| true");
  });
});

describe("D1 Time Travel restore doc", () => {
  it("restore の前に export する手順を持つ", () => {
    const docPath = "docs/d1-time-travel-restore.md";
    expect(existsSync(docPath)).toBe(true);

    const doc = readFileSync(docPath, "utf8");
    const exportIndex = doc.indexOf("wrangler d1 export");
    const restoreIndex = doc.indexOf("wrangler d1 time-travel restore");

    expect(exportIndex).toBeGreaterThanOrEqual(0);
    expect(restoreIndex).toBeGreaterThanOrEqual(0);
    expect(exportIndex).toBeLessThan(restoreIndex);
  });
});
