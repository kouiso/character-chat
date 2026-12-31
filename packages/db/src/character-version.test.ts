import { describe, expect, it } from "vitest";

import {
  canonicalContentJson,
  characterContentSchema,
  composeSystemPrompt,
  storedCharacterContentSchema,
} from "./character-version";

const valid = {
  name: "案内役",
  personality: "旅の案内人",
  speechStyle: "丁寧に話す",
  greeting: "こんにちは。",
};

describe("characterContentSchema の記憶の方針", () => {
  it("memoryInstruction は 2000 字まで通り、2001 字は失敗する", () => {
    const ok = characterContentSchema.safeParse({
      ...valid,
      memoryInstruction: "あ".repeat(2000),
    });
    expect(ok.success).toBe(true);
    const tooLong = characterContentSchema.safeParse({
      ...valid,
      memoryInstruction: "あ".repeat(2001),
    });
    expect(tooLong.success).toBe(false);
  });

  it("memoryKinds は両方切った空配列をそのまま受け入れ、未指定なら全種類を既定にする", () => {
    const none = characterContentSchema.safeParse({ ...valid, memoryKinds: [] });
    expect(none.success).toBe(true);
    if (none.success) expect(none.data.memoryKinds).toEqual([]);

    const byDefault = characterContentSchema.parse(valid);
    expect(byDefault.memoryKinds).toEqual(["fact", "preference"]);
    expect(byDefault.memoryInstruction).toBe("");
  });
});

// 入力項目の棚卸し（#344、docs/investigation/2026-11-30-character-fields-inventory.md）の
// 一覧が実装とずれたら気づけるよう、項目名とモデルに渡る項目を固定する。項目を足す時は棚卸しも更新する。
describe("キャラの入力項目の一覧", () => {
  it("保存する項目は棚卸しの18個", () => {
    expect(Object.keys(characterContentSchema.shape).sort()).toEqual(
      [
        "name",
        "bio",
        "personality",
        "speechStyle",
        "appearance",
        "background",
        "worldSetting",
        "prologue",
        "greeting",
        "privateNotes",
        "userCallName",
        "userRelationship",
        "memoryInstruction",
        "memoryKinds",
        "tags",
        "tagline",
        "openingScenes",
        "lookHair",
        "lookEyes",
        "lookBody",
        "lookOutfit",
        "voiceRef",
        "avatarRef",
        "visibility",
      ].sort(),
    );
  });

  it("モデルへ渡る指示は人格・口調・外見・背景・世界設定・プロローグ・演出メモ・関係性で、紹介とタグは渡らない", () => {
    const prompt = composeSystemPrompt(
      characterContentSchema.parse({
        ...valid,
        bio: "紹介文の印",
        tags: ["タグの印"],
        appearance: "外見の印",
        background: "背景の印",
        worldSetting: "世界の印",
        prologue: "序の印",
        privateNotes: "メモの印",
        userRelationship: "幼なじみの印",
      }),
    );
    for (const mark of [
      "旅の案内人",
      "丁寧に話す",
      "外見の印",
      "背景の印",
      "世界の印",
      "序の印",
      "メモの印",
      "幼なじみの印",
    ]) {
      expect(prompt).toContain(mark);
    }
    expect(prompt).not.toContain("紹介文の印");
    expect(prompt).not.toContain("タグの印");
  });
});

describe("キャラごとの呼び方（userCallName）", () => {
  it("30 字まで通り、31 字は失敗し、前後の空白は取る", () => {
    expect(
      characterContentSchema.safeParse({ ...valid, userCallName: "あ".repeat(30) }).success,
    ).toBe(true);
    expect(
      characterContentSchema.safeParse({ ...valid, userCallName: "あ".repeat(31) }).success,
    ).toBe(false);
    expect(characterContentSchema.parse({ ...valid, userCallName: "  先輩 " }).userCallName).toBe(
      "先輩",
    );
  });

  it("入れると指示文に出て、キャラ側を優先する旨も付く", () => {
    const prompt = composeSystemPrompt(
      characterContentSchema.parse({ ...valid, userCallName: "お嬢様" }),
    );
    expect(prompt).toContain("【ユーザーの呼び方】");
    expect(prompt).toContain("ユーザーを『お嬢様』と呼ぶ");
    expect(prompt).toContain("こちらを使う");
  });

  it("入力に「」『』が含まれても、節の中では取り除く（judge が語尾として拾わんため）", () => {
    const prompt = composeSystemPrompt(
      characterContentSchema.parse({ ...valid, userCallName: "「先輩」" }),
    );
    expect(prompt).toContain("ユーザーを『先輩』と呼ぶ");
    expect(prompt).not.toContain("「");
  });

  it("呼び方のキーが無い旧い版の内容でも、節を出さずに指示文を組める", () => {
    const legacy = { ...characterContentSchema.parse(valid) } as Record<string, unknown>;
    delete legacy.userCallName;
    const prompt = composeSystemPrompt(legacy as Parameters<typeof composeSystemPrompt>[0]);
    expect(prompt).not.toContain("ユーザーの呼び方");
    expect(prompt).not.toContain("undefined");
  });

  it("『』と、文字の間に混じった括弧も保存の時点で取り除く", () => {
    expect(characterContentSchema.parse({ ...valid, userCallName: "『先輩』" }).userCallName).toBe(
      "先輩",
    );
    expect(
      characterContentSchema.parse({ ...valid, userCallName: "太『郎』君" }).userCallName,
    ).toBe("太郎君");
  });

  it("括弧だけの入力は保存の時点で空になり、節も出ず、正規形にも入らない", () => {
    const content = characterContentSchema.parse({ ...valid, userCallName: "「」" });
    expect(content.userCallName).toBe("");
    expect(composeSystemPrompt(content)).not.toContain("ユーザーの呼び方");
    expect(canonicalContentJson(content)).not.toContain("userCallName");
  });

  it("空なら節ごと出ない", () => {
    expect(composeSystemPrompt(characterContentSchema.parse(valid))).not.toContain(
      "ユーザーの呼び方",
    );
  });

  it("呼び方なしで保存済みの版を読むと空になり、そのまま保存し直せる", () => {
    const stored = storedCharacterContentSchema.parse({ ...valid, tags: [], avatarRef: null });
    expect(stored.userCallName).toBe("");
    expect(characterContentSchema.safeParse(stored).success).toBe(true);
  });

  it("呼び方が空なら、項目を足す前の版と同じ正規形（＝同じハッシュ）になる", () => {
    const withEmpty = characterContentSchema.parse(valid);
    const before = { ...withEmpty } as Record<string, unknown>;
    delete before.userCallName;
    delete before.userRelationship;
    for (const key of [
      "tagline",
      "openingScenes",
      "lookHair",
      "lookEyes",
      "lookBody",
      "lookOutfit",
    ])
      delete before[key];
    const legacyJson = JSON.stringify(before, Object.keys(before).sort());
    expect(canonicalContentJson(withEmpty)).toBe(legacyJson);
    expect(canonicalContentJson({ ...withEmpty, userCallName: "先輩" })).toContain("userCallName");
  });
});

describe("キャラごとの関係性（userRelationship）", () => {
  it("500 字まで通り、501 字は失敗し、前後の空白は取る", () => {
    expect(
      characterContentSchema.safeParse({ ...valid, userRelationship: "あ".repeat(500) }).success,
    ).toBe(true);
    expect(
      characterContentSchema.safeParse({ ...valid, userRelationship: "あ".repeat(501) }).success,
    ).toBe(false);
    expect(
      characterContentSchema.parse({ ...valid, userRelationship: "  幼なじみ " }).userRelationship,
    ).toBe("幼なじみ");
  });

  it("入れると指示文に出て、空なら節ごと出ない", () => {
    const prompt = composeSystemPrompt(
      characterContentSchema.parse({ ...valid, userRelationship: "幼なじみで同じ大学の先輩後輩" }),
    );
    expect(prompt).toContain("【関係性】");
    expect(prompt).toContain("幼なじみで同じ大学の先輩後輩");
    expect(composeSystemPrompt(characterContentSchema.parse(valid))).not.toContain("【関係性】");
  });

  it("関係性のキーが無い旧い版の内容でも、節を出さずに指示文を組める", () => {
    const legacy = { ...characterContentSchema.parse(valid) } as Record<string, unknown>;
    delete legacy.userRelationship;
    const prompt = composeSystemPrompt(legacy as Parameters<typeof composeSystemPrompt>[0]);
    expect(prompt).not.toContain("【関係性】");
    expect(prompt).not.toContain("undefined");
  });

  it("関係性なしの既存の版を読むと空になり、そのまま保存し直せる", () => {
    const stored = storedCharacterContentSchema.parse({ ...valid, tags: [], avatarRef: null });
    expect(stored.userRelationship).toBe("");
    expect(characterContentSchema.safeParse(stored).success).toBe(true);
  });

  it("関係性が空なら、項目を足す前の版と同じ正規形（＝同じハッシュ）になる", () => {
    const withEmpty = characterContentSchema.parse(valid);
    const before = { ...withEmpty } as Record<string, unknown>;
    delete before.userCallName;
    delete before.userRelationship;
    for (const key of [
      "tagline",
      "openingScenes",
      "lookHair",
      "lookEyes",
      "lookBody",
      "lookOutfit",
    ])
      delete before[key];
    const legacyJson = JSON.stringify(before, Object.keys(before).sort());
    expect(canonicalContentJson(withEmpty)).toBe(legacyJson);
    expect(canonicalContentJson({ ...withEmpty, userRelationship: "幼なじみ" })).toContain(
      "userRelationship",
    );
  });
});
