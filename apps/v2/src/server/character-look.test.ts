// @vitest-environment node
// 注記 1: 編集画面でつくった子の見た目が、画像の指示まで届く。
import {
  assertAdultOnly,
  createCharacterWithVersion,
  createDb,
  ensureLocalUser,
  readCharacterDetail,
  restoreCharacterVersion,
  updateCharacterWithVersion,
} from "@v2/db";
import { composeVisualPrompt, characterContentSchema } from "@v2/db/character-version";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { openLocalD1, type LocalD1 } from "../../../../packages/db/src/test/local-d1";

import { buildImagePrompt, readCharacterVisual } from "./image-generation";

const content = characterContentSchema.parse({
  name: "案内役",
  personality: "旅の案内人",
  speechStyle: "丁寧に話す",
  greeting: "こんにちは。",
  lookHair: "brown",
});

let local: LocalD1;

beforeAll(async () => {
  local = await openLocalD1();
  await ensureLocalUser(createDb(local.d1));
}, 180_000);
afterAll(async () => {
  await local?.dispose();
});

describe("肌色と体型の英語タグ（IMG-3）", () => {
  it.each([
    ["表の語", "褐色で小柄", "brown hair, petite, tanned skin"],
    [
      "表に無い語",
      "しなやか",
      "brown hair, しなやか body, natural body proportions, natural skin tone",
    ],
    ["空", "", "brown hair, average body, fair skin"],
  ])("%s でも英語のタグが入り、18歳未満の確認を通る", (_, lookBody, expected) => {
    const prompt = composeVisualPrompt({ ...content, lookBody });
    expect(prompt).toBe(expected);
    expect(() => assertAdultOnly([prompt])).not.toThrow();
  });

  it("4 欄がすべて空なら何も足さない", () => {
    expect(composeVisualPrompt({ ...content, lookHair: "" })).toBe("");
  });
});

describe("画像の指示の最後の文（IMG-3）", () => {
  it.each([
    ["小麦色の肌", "小麦色の肌", "a person", ["tanned skin"], ["fair skin"]],
    ["olive skin", "olive skin", "a person", ["olive skin"], ["fair skin"]],
    ["ぽっちゃり", "ぽっちゃり", "a person", ["plump"], ["average body"]],
    [
      "外見に指定があり欄は髪だけ",
      "",
      "dark skin, curvy",
      ["dark skin", "curvy"],
      ["fair skin", "average body"],
    ],
    [
      "日焼けの否定",
      "日焼けしていない",
      "a person",
      ["natural skin tone"],
      ["tanned skin", "fair skin"],
    ],
    ["色白の否定", "色白ではない", "a person", ["natural skin tone"], ["pale skin", "fair skin"]],
    ["単語の途中", "metallic", "a person", ["metallic body"], ["tall"]],
    ["色黒", "色黒", "a person", ["dark skin"], ["fair skin"]],
    ["日に焼けた", "日に焼けた肌", "a person", ["tanned skin"], ["fair skin"]],
    ["ダークスキン", "ダークスキン", "a person", ["dark skin"], ["fair skin"]],
    [
      "欄の skinny",
      "skinny",
      "a person",
      ["natural body proportions", "natural skin tone"],
      ["fair skin", "average body"],
    ],
    ["外見の skinny は肌の指定でない", "", "skinny", ["fair skin"], ["natural skin tone"]],
    [
      "読めない区切り",
      "もち肌で太め",
      "a person",
      // 肌のタグは重みの括弧の外に置く
      ["), natural skin tone,", "natural body proportions"],
      ["fair skin", "average body"],
    ],
    ["外見の色黒と髪だけ", "", "色黒の女性", ["dark skin"], ["fair skin"]],
  ])("%s", async (_, lookBody, appearance, included, excluded) => {
    const db = createDb(local.d1);
    const created = await createCharacterWithVersion(db, "local", { ...content, lookBody });
    await local.d1
      .prepare("UPDATE character SET image_meta = ? WHERE id = ?")
      .bind(JSON.stringify({ appearance, artStyle: "anime" }), created.id)
      .run();
    const visual = await readCharacterVisual(local.d1, created.id);
    const { prompt } = buildImagePrompt(visual, [], "conversation", 1);
    for (const tag of included) expect(prompt).toContain(tag);
    // 「metallic」の中の tall を数えんよう、語の単位で見る
    for (const tag of excluded) expect(prompt).not.toMatch(new RegExp(`\\b${tag}\\b`));
  });
});

describe("「絵の見た目」", () => {
  it("つくった子の画像の指示に入り、空にすると消える", async () => {
    const db = createDb(local.d1);
    const created = await createCharacterWithVersion(db, "local", content);
    const visual = await readCharacterVisual(local.d1, created.id);
    expect(buildImagePrompt(visual, [], "conversation", 1).prompt).toContain("brown hair");

    await updateCharacterWithVersion(db, {
      id: created.id,
      userId: "local",
      expectedRevision: 1,
      content: { ...content, lookHair: "" },
    });
    // 取り込んだ値が無い子は、欄を空にすると指示に残る物が無い
    expect((await readCharacterVisual(local.d1, created.id)).visualPrompt).toBeNull();
  });

  const imported = "a person with silver hair";
  const meta = JSON.stringify({ appearance: "a person", artStyle: "anime" });

  it.each([
    ["image_meta あり・欄を空にする", meta, "clear"],
    ["image_meta なし・欄を空にする", null, "clear"],
    ["image_meta あり・前の版へ戻す", meta, "restore"],
    ["image_meta なし・前の版へ戻す", null, "restore"],
  ])("取り込んだ見た目は欄を保存した後も戻る（%s）", async (_, imageMeta, way) => {
    const db = createDb(local.d1);
    const id = crypto.randomUUID();
    await local.d1
      .prepare(
        "INSERT INTO character (id, user_id, name, system_prompt, greeting, tags, visual_prompt, image_meta, created_at) VALUES (?, 'local', '案内役', '旅の案内人', 'こんにちは。', '[]', ?, ?, 1)",
      )
      .bind(id, imported, imageMeta)
      .run();
    const before = await readCharacterDetail(db, id, "local");
    if (!before?.currentVersionId) throw new Error("版が作られていない");
    const saved = await updateCharacterWithVersion(db, {
      id,
      userId: "local",
      expectedRevision: before.revision,
      content: { ...before.content, lookHair: "brown" },
    });
    if (!saved) throw new Error("保存できていない");
    expect((await readCharacterVisual(local.d1, id)).visualPrompt).toBe(
      "brown hair, average body, fair skin",
    );

    if (way === "clear") {
      await updateCharacterWithVersion(db, {
        id,
        userId: "local",
        expectedRevision: saved.revision,
        content: { ...before.content, lookHair: "" },
      });
    } else {
      await restoreCharacterVersion(db, {
        id,
        userId: "local",
        versionId: before.currentVersionId,
        expectedRevision: saved.revision,
      });
    }

    expect((await readCharacterVisual(local.d1, id)).visualPrompt).toBe(imported);
    const column = await local.d1
      .prepare("SELECT visual_prompt FROM character WHERE id = ?")
      .bind(id)
      .first<{ visual_prompt: string | null }>();
    expect(column?.visual_prompt).toBe(imported);
  });
});

describe("編集した項目は、取り込んだ値（image_meta）より欄を使う", () => {
  const appearance =
    "a person with silver hair and blue eyes, curvy, dark skin, wearing white dress";
  const outfit = "school uniform";
  const old = ["silver hair", "blue eyes", "curvy", "white dress", "school uniform"];
  const empty = { lookHair: "", lookEyes: "", lookBody: "", lookOutfit: "" };

  const build = async (
    look: Partial<typeof empty>,
    meta: { appearance: string; outfit?: string } = { appearance, outfit },
  ) => {
    const db = createDb(local.d1);
    const created = await createCharacterWithVersion(db, "local", {
      ...content,
      ...empty,
      ...look,
    });
    await local.d1
      .prepare("UPDATE character SET image_meta = ? WHERE id = ?")
      .bind(JSON.stringify({ ...meta, artStyle: "anime" }), created.id)
      .run();
    const visual = await readCharacterVisual(local.d1, created.id);
    return {
      id: created.id,
      visual,
      prompt: buildImagePrompt(visual, [], "conversation", 1).prompt,
    };
  };

  it.each([
    ["髪", { lookHair: "brown" }, "brown hair", ["silver hair"]],
    ["目", { lookEyes: "green" }, "green eyes", ["blue eyes"]],
    ["体型", { lookBody: "小柄" }, "petite", ["curvy"]],
    ["表に無い体型", { lookBody: "しなやか" }, "しなやか body", ["curvy"]],
    ["服", { lookOutfit: "red coat" }, "wearing red coat", ["white dress", "school uniform"]],
  ])("%s だけを編集する", async (_, look, added, removed) => {
    const { prompt } = await build(look);
    expect(prompt).toContain(added);
    expect(prompt).toContain("dark skin");
    expect(prompt).toContain("a person");
    for (const tag of old) {
      if (removed.includes(tag)) expect(prompt).not.toContain(tag);
      else expect(prompt).toContain(tag);
    }
  });

  it("体型の欄で肌を指定した時だけ、取り込んだ肌を使わない", async () => {
    const { prompt } = await build({ lookBody: "色白" });
    expect(prompt).toContain("pale skin");
    expect(prompt).not.toContain("dark skin");
    expect(prompt).toContain("curvy");
  });

  it("日本語の外見でも、編集した髪と服だけを外す", async () => {
    const { prompt } = await build(
      { lookHair: "black", lookOutfit: "red coat" },
      { appearance: "明るい茶髪のポニーテール、日焼けした肌、軽いパーカー姿、眠そうな目" },
    );
    expect(prompt).not.toContain("茶髪");
    expect(prompt).not.toContain("パーカー");
    expect(prompt).toContain("日焼けした肌");
    expect(prompt).toContain("眠そうな目");
  });

  it.each([
    [
      "下線つきのタグ",
      { lookHair: "brown", lookEyes: "green", lookOutfit: "red coat" },
      "silver_hair, blue_eyes, dark_skin, white_dress",
      ["dark_skin"],
      ["silver_hair", "blue_eyes", "white_dress", "fair skin"],
    ],
    ["で でつないだ髪と目", { lookHair: "black" }, "銀髪で青い目", ["青い目"], ["銀髪"]],
    [
      "wearing の前の髪",
      { lookHair: "brown" },
      "silver hair wearing a white dress",
      ["white dress"],
      ["silver hair"],
    ],
    [
      "wearing の後の服",
      { lookOutfit: "red coat" },
      "silver hair wearing a white dress",
      ["silver hair"],
      ["white dress"],
    ],
    [
      "表で読める体型と混ざった髪",
      { lookHair: "brown" },
      "silver-haired slender woman",
      ["slender"],
      ["silver-haired"],
    ],
    ["体型と混ざった肌", { lookBody: "色白" }, "褐色で小柄", ["pale skin", "petite"], ["褐色"]],
    ["年齢と混ざった髪", { lookHair: "brown" }, "25歳の銀髪の女性", ["25歳"], ["銀髪"]],
  ])("%sでも、編集した項目の値は残さない", async (_, look, imported, kept, removed) => {
    const { prompt } = await build(look, { appearance: imported });
    for (const tag of kept) expect(prompt).toContain(tag);
    for (const tag of removed) expect(prompt).not.toContain(tag);
  });

  it("前の版へ戻すと、取り込んだ値で組んだ元の指示に戻る", async () => {
    const before = await build({});
    const db = createDb(local.d1);
    const first = await readCharacterDetail(db, before.id, "local");
    if (!first?.currentVersionId) throw new Error("版が無い");
    await updateCharacterWithVersion(db, {
      id: before.id,
      userId: "local",
      expectedRevision: first.revision,
      content: { ...content, ...empty, lookHair: "brown", lookOutfit: "red coat" },
    });
    await restoreCharacterVersion(db, {
      id: before.id,
      userId: "local",
      versionId: first.currentVersionId,
      expectedRevision: first.revision + 1,
    });
    const visual = await readCharacterVisual(local.d1, before.id);
    expect(buildImagePrompt(visual, [], "conversation", 1).prompt).toBe(before.prompt);
  });

  it("欄を空に戻すと、取り込んだ値で組んだ元の指示に戻る", async () => {
    const before = await build({});
    const { id } = before;
    const db = createDb(local.d1);
    const promptNow = async () =>
      buildImagePrompt(await readCharacterVisual(local.d1, id), [], "conversation", 1).prompt;
    await updateCharacterWithVersion(db, {
      id,
      userId: "local",
      expectedRevision: 1,
      content: { ...content, ...empty, lookHair: "brown", lookOutfit: "red coat" },
    });
    expect(await promptNow()).not.toContain("silver hair");
    await updateCharacterWithVersion(db, {
      id,
      userId: "local",
      expectedRevision: 2,
      content: { ...content, ...empty },
    });
    expect(await promptNow()).toBe(before.prompt);
  });

  it("LoRA の指示は変えず、18歳未満の確認は外す前の値を見る", async () => {
    const { visual } = await build({ lookOutfit: "red coat" });
    const lora = { ...visual, loraModel: "m", loraWeight: 0.8, loraTriggerPrompt: "sks woman" };
    expect(buildImagePrompt(lora, [], "conversation", 1).prompt).toContain("school uniform");
    const minor = await build({}, { appearance: "a person", outfit });
    expect(() =>
      buildImagePrompt(
        {
          ...minor.visual,
          imageMeta: { appearance: "15 years old, silver hair", artStyle: "anime" },
          editedLook: { ...empty, lookHair: "brown" },
        },
        [],
        "conversation",
        1,
      ),
    ).toThrow();
  });
});
