// 板（doc/design/v2/board）の状態と文を、そのまま試験の期待値にする。
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";
import { z } from "zod";

const DESIGN = resolve(__dirname, "../../../../doc/design/v2");
const kindsSchema = z.record(z.string(), z.array(z.object({ label: z.string() })));

export const boardLabels = (board: string): string[] => {
  const kinds = kindsSchema.parse(
    JSON.parse(readFileSync(resolve(DESIGN, "docs/states-kinds.json"), "utf8")),
  );
  const states = kinds[board];
  if (!states) throw new Error(`板がありません: ${board}`);
  return states.map((state) => state.label);
};

// これより長い文字列は「長すぎる」状態を作る見本の入力で、画面の文ではない
const SAMPLE_LIMIT = 120;
const squash = (value: string) => value.replace(/\s+/g, "");
const ATTRIBUTES = ["aria-label", "placeholder", "value", "alt"];

const fragments = (root: Node): string[] => {
  const found: string[] = [];
  const visit = (node: Node) => {
    if (node instanceof Element) {
      if (["STYLE", "SCRIPT", "TITLE", "HELMET"].includes(node.tagName)) return;
      for (const name of ATTRIBUTES) {
        if (name === "alt") continue;
        const value = node.getAttribute(name);
        const isRange = node.getAttribute("type") === "range";
        if (value && !isRange) found.push(value);
      }
      node.childNodes.forEach(visit);
    } else if (node.nodeType === Node.TEXT_NODE && node.textContent?.trim()) {
      found.push(node.textContent.trim());
    }
  };
  visit(root);
  return found;
};

const parsed = new Map<string, string[]>();
const boardFragments = (board: string): string[] => {
  const cached = parsed.get(board);
  if (cached) return cached;
  const html = readFileSync(resolve(DESIGN, `board/${board}.dc.html`), "utf8");
  const all = fragments(new DOMParser().parseFromString(html, "text/html").body);
  parsed.set(board, all);
  return all;
};

export const boardTexts = (board: string, label: string): string[] => {
  const all = boardFragments(board);
  const labels = boardLabels(board);
  const starts: number[] = [];
  let from = 0;
  for (const name of labels) {
    const at = all.indexOf(name, from);
    if (at < 0) throw new Error(`板 ${board} に状態の帯がありません: ${name}`);
    starts.push(at);
    from = at + 1;
  }
  const index = labels.indexOf(label);
  if (index < 0) throw new Error(`板 ${board} に無い状態です: ${label}`);
  const part = all.slice((starts[index] ?? 0) + 1, starts[index + 1] ?? all.length);
  return [...new Set(part.filter((text) => text.length <= SAMPLE_LIMIT))];
};

const rendered = (root: Element): string => {
  const parts = [root.textContent ?? ""];
  for (const element of [root, ...root.querySelectorAll("*")]) {
    for (const name of ATTRIBUTES) parts.push(element.getAttribute(name) ?? "");
    if (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement) {
      parts.push(element.value);
    }
  }
  return parts.map(squash).join("\u0000");
};

/** 板のその状態に在る文が、全部画面に出ていることを確かめる。sample は見本の人名・台詞・日時。 */
export const expectBoardCopy = (
  board: string,
  label: string,
  sample: readonly (string | RegExp)[] = [],
) => {
  const screenText = rendered(document.body);
  const missing = boardTexts(board, label).filter(
    (text) =>
      !sample.some((s) => (typeof s === "string" ? s === text : s.test(text))) &&
      !screenText.includes(squash(text)),
  );
  expect(missing, `${board}「${label}」に無い文`).toEqual([]);
};

export type BoardCase = {
  show: () => void | Promise<void>;
  sample?: readonly (string | RegExp)[];
};

/** 板の状態を 1 つ残らず 1 件ずつ出す。状態が欠けても余っても落ちる。 */
export const describeBoard = (board: string, cases: Record<string, BoardCase>) => {
  describe(`板 ${board}`, () => {
    it("状態の一覧が板と同じ", () => {
      expect(Object.keys(cases)).toEqual(boardLabels(board));
    });
    it.each(Object.entries(cases))("%s", async (label, state) => {
      await state.show();
      expectBoardCopy(board, label, state.sample);
    });
  });
};
