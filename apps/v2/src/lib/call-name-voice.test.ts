import { characterContentSchema, composeSystemPrompt } from "@v2/db/character-version";
import { extractVoice, voiceCheck } from "@v2/judge";
import { describe, expect, it } from "vitest";

// db が書く「ユーザーの呼び方」節の書式と、judge が読む正規表現がずれたら落ちる結合試験。
const sheetWith = (userCallName: string) =>
  composeSystemPrompt(
    characterContentSchema.parse({
      name: "案内役",
      personality: "旅の案内人",
      speechStyle: "二人称: あなた",
      greeting: "こんにちは。",
      userCallName,
    }),
  );

describe("composeSystemPrompt と extractVoice の呼び方の受け渡し", () => {
  it("db が出した節から judge が呼び方を読み、呼び方に含まれる「君」を許す", () => {
    const voice = extractVoice(sheetWith("太郎君"));
    expect(voice.userCallName).toBe("太郎君");
    expect(
      voiceCheck("<dialogue>太郎君、行こう</dialogue>", voice).forbiddenAddress,
    ).toBeUndefined();
  });

  it("呼び方が空なら judge は呼び方を読まない", () => {
    expect(extractVoice(sheetWith("")).userCallName).toBeUndefined();
  });
});
