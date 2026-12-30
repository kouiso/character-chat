// 生成を呼ぶファイルは全部ここに載せる。載っていない経路が増えたら落とす。
import { readdirSync, readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

const CALL =
  /createNovitaClient|createRunwareClient|createModelChain|createOpenRouterModel|\.invoke\(|\.stream\(|positivePrompt/;
const EXEMPT: Record<string, string> = {
  "image-novita.ts": "送るだけ。呼ぶ側で確かめる",
  "image-runware.ts": "送るだけ。呼ぶ側で確かめる",
  "memory-queue.ts": "会話から事実を抜くだけで、人物を生成しない",
  "engine.ts": "指示文は packages/prompt で組み、18歳未満の行が入っている",
  "api-group.ts": "model を作るだけ。指示文は group-turn.ts が組む",
};
const GUARD = /assertAdultOnly|MINOR_PROMPT_LINE|MINOR_NEGATIVE_TAGS/;

const files = readdirSync(__dirname).filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts"));
const callers = files.filter((f) => CALL.test(readFileSync(`${__dirname}/${f}`, "utf8")));

describe("全ての生成の経路に18歳未満の制約の目印があるか", () => {
  it.each(callers.filter((f) => !(f in EXEMPT)))("%s", (file) => {
    expect(readFileSync(`${__dirname}/${file}`, "utf8")).toMatch(GUARD);
  });
});
