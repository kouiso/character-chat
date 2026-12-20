import { describe, expect, it } from "vitest";

import { findMinorViolation } from "../functions/api/lib/minor-guard";

import { characters } from "./seed";

describe("シードのキャラに未成年の設定が無い", () => {
  // 保存時の検査（minor-guard）と同じ判定で見る。シードだけ別の語の一覧を持たない。
  it("全カードが minor-guard に当たらない", () => {
    const hits = characters
      .map((card) => ({
        id: card.id,
        violation: findMinorViolation([
          card.name,
          card.systemPrompt,
          card.visualPrompt,
          card.greeting,
          ...card.tags,
        ]),
      }))
      .filter((hit) => hit.violation !== null)
      .map((hit) => `${hit.id}: ${hit.violation?.matched}`);

    expect(hits).toEqual([]);
  });

  it("高校生・生徒の設定として削除したカードが戻っていない", () => {
    const removed = ["char-suzune-kyudo", "char-elena-coach", "char-mei-yokyo", "char-kaori"];

    expect(characters.map((card) => card.id).filter((id) => removed.includes(id))).toEqual([]);
  });
});
