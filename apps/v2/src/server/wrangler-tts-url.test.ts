// @vitest-environment node
// RIT-210 FR-7: 本番（rag）と staging の読み上げ機の接続先に localhost を置かない。
// Worker の localhost は Worker 自身なので、本番で声が出ないまま届かない fetch が走り続けるため。
import { readFileSync } from "node:fs";

import * as ts from "typescript";
import { describe, expect, it } from "vitest";
import { z } from "zod";

const varsSchema = z
  .object({
    V2_TTS_PROVIDER: z.enum(["voicevox", "none"]),
    V2_TTS_VOICEVOX_URL: z.string().optional(),
    V2_TTS_AIVIS_URL: z.string().optional(),
  })
  .passthrough();

const readConfig = () => {
  const source = readFileSync(new URL("../../wrangler.jsonc", import.meta.url), "utf8");
  const parsed = ts.parseConfigFileTextToJson("wrangler.jsonc", source);
  expect(parsed.error).toBeUndefined();
  return z
    .object({
      env: z.object({
        rag: z.object({ vars: varsSchema }),
        staging: z.object({ vars: varsSchema }),
      }),
    })
    .parse(parsed.config);
};

const LOCAL = /localhost|127\.0\.0\.1|\[::1\]/i;

describe("読み上げ機の接続先（本番・staging）", () => {
  for (const name of ["rag", "staging"] as const) {
    it(`${name} は localhost を置かず、voicevox なら https の接続先を持つ`, () => {
      const vars = readConfig().env[name].vars;
      for (const url of [vars.V2_TTS_VOICEVOX_URL, vars.V2_TTS_AIVIS_URL]) {
        expect(url ?? "").not.toMatch(LOCAL);
      }
      if (vars.V2_TTS_PROVIDER === "voicevox") {
        expect(vars.V2_TTS_VOICEVOX_URL ?? "").toMatch(/^https:\/\//);
      }
    });
  }
});
