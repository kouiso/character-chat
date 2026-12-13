// @vitest-environment node
// シェルを子プロセスで動かすため node 環境で走らせる。
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { describe, expect, it } from "vitest";

const script = path.resolve(__dirname, "fad-distribute.sh");
const appId = "1:123456789012:android:0123456789abcdef";

function run(env: Record<string, string>, args: string[]) {
  const result = spawnSync("bash", [script, ...args], {
    encoding: "utf8",
    env: { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "", ...env },
  });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

function dummyApk() {
  const dir = mkdtempSync(path.join(tmpdir(), "fad-"));
  const apk = path.join(dir, "app-release.apk");
  writeFileSync(apk, "not a real apk");
  return apk;
}

const base = { FAD_APP_ID: appId, FIREBASE_TOKEN: "dummy", FAD_DRY_RUN: "1" };

describe("fad-distribute.sh", () => {
  it("宛先は持ち主 1 人に固定されている", () => {
    // 人を足す時は持ち主の言葉を受けて、このテストとスクリプトを同じ PR で直す。
    const source = readFileSync(script, "utf8");
    expect(source).toMatch(/^ALLOWED_TESTERS=\("kouiso@ritmo\.co\.jp"\)$/m);
  });

  it("既定では持ち主だけに配る", () => {
    const r = run(base, [dummyApk()]);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain(`--app ${appId}`);
    expect(r.stdout).toContain("--testers kouiso@ritmo.co.jp ");
  });

  it("許可していない宛先は断る", () => {
    const r = run({ ...base, FAD_TESTERS: "kouiso@ritmo.co.jp,someone@example.com" }, [dummyApk()]);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("someone@example.com");
  });

  it("許可外の宛先が先頭に来ても断る", () => {
    const r = run({ ...base, FAD_TESTERS: "someone@example.com,kouiso@ritmo.co.jp" }, [dummyApk()]);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("someone@example.com");
    expect(r.stdout).not.toContain("dry-run");
  });

  it("宛先の大文字と空白は整えてから照らす", () => {
    const r = run({ ...base, FAD_TESTERS: " Kouiso@Ritmo.co.jp " }, [dummyApk()]);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("--testers kouiso@ritmo.co.jp ");
  });

  it("改行を挟んだ宛先は断る", () => {
    const r = run({ ...base, FAD_TESTERS: "kouiso@ritmo.co.jp,\nsomeone@example.com" }, [
      dummyApk(),
    ]);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("改行");
    expect(r.stdout).not.toContain("dry-run");
  });

  it("宛先が空なら止まる", () => {
    for (const testers of [",", " , "]) {
      const r = run({ ...base, FAD_TESTERS: testers }, [dummyApk()]);
      expect(r.status).toBe(1);
      expect(r.stderr).toContain("宛先が空");
    }
  });

  it("グループでの配布は断る", () => {
    const r = run({ ...base, FAD_GROUPS: "testers" }, [dummyApk()]);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("FAD_GROUPS");
  });

  it("アプリの ID が無い・形が違う時は止まる", () => {
    const missing = run({ ...base, FAD_APP_ID: "" }, [dummyApk()]);
    expect(missing.status).toBe(1);
    expect(missing.stderr).toContain("FAD_APP_ID が無い");
    const ios = run({ ...base, FAD_APP_ID: "1:1:ios:abc" }, [dummyApk()]);
    expect(ios.status).toBe(1);
    expect(ios.stderr).toContain("Android アプリの ID の形でない");
  });

  it("認証が無い時は止まる", () => {
    const r = run({ ...base, FIREBASE_TOKEN: "" }, [dummyApk()]);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("FIREBASE_TOKEN");
  });

  it("ビルドする時は署名鍵が無ければビルドの前に止まる", () => {
    const r = run(base, []);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("ANDROID_KEYSTORE_FILE");
  });
});
