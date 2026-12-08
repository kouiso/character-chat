import { afterEach, describe, expect, it } from "vitest";

import { characterDraftKey, readCharacterDraft } from "./character-draft";

afterEach(() => localStorage.clear());

const legacyContent = {
  name: "案内役",
  bio: "",
  personality: "旅の案内人",
  speechStyle: "丁寧に話す",
  appearance: "",
  background: "",
  worldSetting: "",
  prologue: "",
  greeting: "こんにちは。",
  privateNotes: "",
  tags: [],
  voiceRef: null,
  avatarRef: null,
  visibility: "private",
};

describe("readCharacterDraft", () => {
  it("呼び方・関係性・記憶の項目が無い旧い下書きも捨てず、既定値で復元する", () => {
    const key = characterDraftKey("owner", "character");
    localStorage.setItem(
      key,
      JSON.stringify({
        schemaVersion: 1,
        expectedRevision: 2,
        content: legacyContent,
        tagsText: "",
      }),
    );
    const draft = readCharacterDraft(key);
    expect(draft?.content.userCallName).toBe("");
    expect(draft?.content.userRelationship).toBe("");
    expect(draft?.content.memoryKinds).toEqual(["fact", "preference"]);
    expect(draft?.expectedRevision).toBe(2);
  });
});
