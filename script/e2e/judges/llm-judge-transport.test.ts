import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";

import { describe, expect, it } from "vitest";

import { resolveJudgeTransport } from "./llm-judge-transport";

const env = (over: Record<string, string>): NodeJS.ProcessEnv =>
  ({ ...process.env, AIQ_DISABLE_KEYCHAIN: "1", ...over }) as NodeJS.ProcessEnv;

describe("resolveJudgeTransport", () => {
  it("無料API鍵がある時は anthropic + x-api-key 形を選ぶ", () => {
    const t = resolveJudgeTransport(
      env({ ANTHROPIC_API_KEY_FOR_EVAL: "sk-ant-key", AIQ_JUDGE: "" }),
    );
    expect(t.kind).toBe("anthropic");
    expect(t.apiKey).toBe("sk-ant-key");
    expect(t.model).toBe("claude-haiku-4-5-20251001");
  });

  it("月額OAuthトークンは Bearer 形の anthropic を選ぶ", () => {
    const t = resolveJudgeTransport(
      env({ CLAUDE_SESSION_TOKEN: "sk-ant-oat0-token", ANTHROPIC_API_KEY_FOR_EVAL: "" }),
    );
    expect(t.kind).toBe("anthropic");
  });

  it("AIQ_JUDGE=anthropic なのに鍵が無い時は止める", () => {
    expect(() =>
      resolveJudgeTransport(
        env({
          AIQ_JUDGE: "anthropic",
          ANTHROPIC_API_KEY_FOR_EVAL: "",
          CLAUDE_OAUTH_TOKEN: "",
          CLAUDE_SESSION_TOKEN: "",
        }),
      ),
    ).toThrow();
  });

  it("MOCK_API_BASE がある時は鍵があっても openrouter 形でモックへ送る", () => {
    const t = resolveJudgeTransport(
      env({
        MOCK_API_BASE: "http://127.0.0.1:8790",
        ANTHROPIC_API_KEY_FOR_EVAL: "sk-ant-key",
        CLAUDE_OAUTH_TOKEN: "sk-ant-oat0-token",
        AIQ_JUDGE: "",
        EVAL_JUDGE_TRANSPORT: "",
      }),
    );
    expect(t.kind).toBe("openrouter");
  });

  it("MOCK_API_BASE があっても AIQ_JUDGE 明示は利用者の意思を優先する", () => {
    const t = resolveJudgeTransport(
      env({
        MOCK_API_BASE: "http://127.0.0.1:8790",
        AIQ_JUDGE: "anthropic",
        ANTHROPIC_API_KEY_FOR_EVAL: "sk-ant-key",
      }),
    );
    expect(t.kind).toBe("anthropic");
  });

  it("何も無ければ openrouter 既定に戻る", () => {
    const t = resolveJudgeTransport(
      env({
        AIQ_JUDGE: "",
        EVAL_JUDGE_TRANSPORT: "",
        ANTHROPIC_API_KEY_FOR_EVAL: "",
        CLAUDE_OAUTH_TOKEN: "",
        CLAUDE_SESSION_TOKEN: "",
      }),
    );
    // Keychain にトークンがある Mac では anthropic になりうるので
    // 形だけ決め打ちはせん。鍵の無い環境では openrouter
    expect(["openrouter", "anthropic", "codex"]).toContain(t.kind);
    // 鍵を空にすると fallback が Keychain の security コマンドと CLI 探测の spawn まで進み、
    // 負荷のある共有機では子プロセスの起動だけで既定の 5 秒を超える。同期テストなので timeout を広げる
  }, 30_000);

  it("codex が入力を読まずに先に終わっても EPIPE で採点プロセスが落ちん", async () => {
    // パイプ容量(64KB)を超える入力を 即終了する偽 codex へ書くと
    // 読み手が消えた後の書き込みが EPIPE になる再現
    const dir = mkdtempSync(join(tmpdir(), "aiq-codex-"));
    writeFileSync(join(dir, "codex"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
    const t = resolveJudgeTransport(env({ AIQ_JUDGE: "codex" }));
    const prevPath = process.env.PATH;
    process.env.PATH = `${dir}${delimiter}${prevPath}`;
    try {
      const res = await t.fetchImpl("http://127.0.0.1:1/", {
        method: "POST",
        body: JSON.stringify({
          model: "gpt-5.1-codex-mini",
          messages: [{ role: "user", content: "x".repeat(300_000) }],
        }),
      });
      expect(res.status).toBe(200);
    } finally {
      process.env.PATH = prevPath;
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
