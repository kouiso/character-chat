import { beforeEach, describe, expect, it } from "vitest";

import {
  CHARACTER_DRAFT_KEY,
  createEmptyCharacterDraft,
  readCharacterDraft,
} from "./character-draft";

describe("readCharacterDraft", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("外した選択肢が残る古い下書きでも落ちず、今の選択肢だけを返す", () => {
    const draft = createEmptyCharacterDraft();
    draft.step = "wizard-step1";
    draft.selections.types = ["JK", "ギャル"];
    draft.selections.relations = ["後輩"];
    draft.lastRequest = {
      selections: { ...draft.selections, types: ["ロリ系", "お嬢様"] },
      situation: "",
      details: "",
    };
    localStorage.setItem(CHARACTER_DRAFT_KEY, JSON.stringify(draft));

    const loaded = readCharacterDraft();

    expect(loaded?.selections.types).toEqual(["ギャル"]);
    expect(loaded?.selections.relations).toEqual(["後輩"]);
    expect(loaded?.lastRequest?.selections.types).toEqual(["お嬢様"]);
  });
});
