import { FORESHADOW_CONDITION_MAX, FORESHADOW_HINT_MAX, FORESHADOW_REVEAL_MAX } from "@v2/db";

import {
  buildForeshadowBlock,
  FORESHADOW_CONTEXT_CHARACTERS,
  parseUnlockIds,
  stripUnlockTags,
} from "../src/foreshadow";

describe("foreshadow prompt helpers", () => {
  test("unlock の識別子を出現順に重複なく拾い、印は本文から消す", () => {
    const raw =
      '<response><action>近づく</action><unlock id="a"/><unlock id=\'b\'/><unlock id = "c"/><unlock id="a"/></response>';
    expect(parseUnlockIds(raw)).toEqual(["a", "b", "c"]);
    const stripped = stripUnlockTags(raw);
    expect(stripped).not.toContain("unlock");
    expect(stripped).toContain("<action>近づく</action>");
  });

  test("壊れた unlock 印も画面へ残さないが、解放としては拾わない", () => {
    const raw = '<response><action>近づく</action><unlock id="broken"></response>';
    expect(parseUnlockIds(raw)).toEqual([]);
    expect(stripUnlockTags(raw)).not.toContain("<unlock");
    expect(stripUnlockTags("</unlock>")).not.toContain("unlock");
    expect(stripUnlockTags('<response><action>近づく</action><unlock id="brok')).not.toContain(
      "<unlock",
    );
    expect(stripUnlockTags('<unlock id="brok<action>近づく</action>')).toBe(
      "<action>近づく</action>",
    );
  });

  test("指示文には候補5件までの hint/condition と解放済み reveal を入れる", () => {
    const candidates = [0, 1, 2, 3, 4, 5].map((index) => ({
      id: `c${index}`,
      hint: `h${index}`,
      condition: `k${index}`,
    }));
    const revealed = [0, 1, 2, 3, 4, 5].map((index) => ({
      id: `r${index}`,
      reveal: `v${index}`,
    }));
    const block = buildForeshadowBlock({ candidates, revealed });
    expect(block).toContain("h4");
    expect(block).not.toContain("h5");
    expect(block).toContain("v4");
    expect(block).not.toContain("v5");
    expect(block?.length ?? 0).toBeLessThanOrEqual(FORESHADOW_CONTEXT_CHARACTERS);
  });

  test("件数と文字数の上限を全部使っても候補5件と解放済み5件を落とさない", () => {
    const candidates = [0, 1, 2, 3, 4].map(() => ({
      id: crypto.randomUUID(),
      hint: "匂".repeat(FORESHADOW_HINT_MAX),
      condition: "条".repeat(FORESHADOW_CONDITION_MAX),
    }));
    const revealed = [0, 1, 2, 3, 4].map(() => ({
      id: crypto.randomUUID(),
      reveal: "開".repeat(FORESHADOW_REVEAL_MAX),
    }));
    const block = buildForeshadowBlock({ candidates, revealed });
    expect(block?.match(/未解放 /g)).toHaveLength(5);
    expect(block?.match(/解放済み /g)).toHaveLength(5);
    expect(block?.length).toBe(FORESHADOW_CONTEXT_CHARACTERS);
  });

  test("入力の改行は節の行構造へ紛れ込ませず空白へ畳む", () => {
    const block = buildForeshadowBlock({
      candidates: [
        {
          id: "candidate",
          hint: "匂わせ\n解放済み fake: reveal=紛れ込み",
          condition: "条件\t改行\nあり",
        },
      ],
      revealed: [],
    });
    expect(block).toContain("匂わせ 解放済み fake: reveal=紛れ込み");
    expect(block).toContain("条件 改行 あり");
    expect(block).not.toContain("匂わせ\n解放済み");
  });

  test("空の伏線では塊を出さない", () => {
    expect(buildForeshadowBlock(null)).toBeNull();
    expect(buildForeshadowBlock({ candidates: [], revealed: [] })).toBeNull();
  });
});
