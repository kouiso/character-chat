// 板（doc/design/v2/board）の状態と文を、そのまま試験の期待値にする。
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { cleanup } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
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

const isHidden = (element: Element) =>
  ["STYLE", "SCRIPT"].includes(element.tagName) ||
  element.hasAttribute("hidden") ||
  (element.tagName === "DIALOG" && !element.hasAttribute("open"));

// 属性と入力欄の今の値。入力欄は中身を子ノードで読まないので true を返す。
const addOwnTexts = (element: Element, add: (text: string) => void): boolean => {
  const isInput = element instanceof HTMLInputElement;
  for (const name of ATTRIBUTES) {
    // 入力欄の value 属性は打ち直す前の初期値が残るので、下で今の値を読む。
    if (!(isInput && name === "value")) add(element.getAttribute(name) ?? "");
  }
  if (!isInput && !(element instanceof HTMLTextAreaElement)) return false;
  if (element.type !== "hidden") add(element.value);
  return true;
};

// 画面に出ている文を 1 つずつの集合にする。1 本につなぐと、消えた「保存」が
// 「保存すると…」に当たって通るため。
const screenTexts = (root: Element): Set<string> => {
  const units = new Set<string>();
  // 吹き出しは pre-wrap で改行をそのまま行にする。板は <br> で行を分けて書くので、
  // 行ごとも 1 つの文にする。
  const add = (text: string) => {
    for (const unit of [text, ...text.split("\n")]) units.add(squash(unit));
  };
  const visit = (element: Element): string => {
    if (isHidden(element) || addOwnTexts(element, add)) return "";
    let whole = "";
    // React は `{n} 枚` を複数のテキストノードに割る。隣に別の要素が在ると要素の文では
    // 拾えないので、続いているノードをつないだ物も 1 つの文にする。
    let run = "";
    for (const child of element.childNodes) {
      if (child instanceof Text) {
        add(child.data);
        run += child.data;
        whole += child.data;
      } else if (child instanceof Element) {
        add(run);
        run = "";
        whole += visit(child);
      }
    }
    add(run);
    add(whole);
    return whole;
  };
  visit(root);
  return units;
};

/** 板のその状態に在る文が、全部画面に出ていることを確かめる。sample は見本の人名・台詞・日時。 */
export const expectBoardCopy = (
  board: string,
  label: string,
  sample: readonly (string | RegExp)[] = [],
) => {
  const onScreen = screenTexts(document.body);
  const missing = boardTexts(board, label).filter(
    (text) =>
      !sample.some((s) => (typeof s === "string" ? s === text : s.test(text))) &&
      !onScreen.has(squash(text)),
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
    // 前の状態の DOM が残ると、次の状態に無い文が在ることになる。
    afterEach(cleanup);
    it("状態の一覧が板と同じ", () => {
      expect(Object.keys(cases)).toEqual(boardLabels(board));
    });
    it.each(Object.entries(cases))("%s", async (label, state) => {
      await state.show();
      expectBoardCopy(board, label, state.sample);
    });
  });
};
