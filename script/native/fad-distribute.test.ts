// @vitest-environment node
// シェルを子プロセスで動かすため node 環境で走らせる。
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { OWNER_SHA256, pickOwner, sha256 } from "./fad-owner";

const script = path.resolve(__dirname, "fad-distribute.sh");
const appId = "1:123456789012:android:0123456789abcdef";

const owner = "owner@example.com";

// 本物の宛先はテストにも書かない。ハッシュだけを見本の持ち主に替えた写しを流す。
function copyForOwner() {
  const dir = path.join(mkdtempSync(path.join(tmpdir(), "fad-script-")), "script/native");
  mkdirSync(dir, { recursive: true });
  const copy = path.join(dir, "fad-distribute.sh");
  writeFileSync(
    copy,
    readFileSync(script, "utf8").replace(
      /^ALLOWED_TESTER_SHA256=.*$/m,
      `ALLOWED_TESTER_SHA256="${sha256(owner)}"`,
    ),
  );
  return copy;
}

const target = copyForOwner();

function run(env: Record<string, string>, args: string[]) {
  const result = spawnSync("bash", [target, ...args], {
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

const base = {
  FAD_APP_ID: appId,
  FAD_TESTERS: owner,
  FAD_RELEASE_NOTES: "test",
  FIREBASE_TOKEN: "dummy",
  FAD_DRY_RUN: "1",
};

describe("fad-distribute.sh", () => {
  it("宛先は持ち主 1 人に固定されている", () => {
    // 人を足す時は持ち主の言葉を受けて、このテストとスクリプトを同じ PR で直す。
    const source = readFileSync(script, "utf8");
    expect(source).toContain(
      '\nALLOWED_TESTER_SHA256="a0b21ea3a8b178b252e57ae5ddfdd978211fba7d4ff439b6b4dbbffb55c61be4"\n',
    );
  });

  it("持ち主だけに配る", () => {
    const r = run(base, [dummyApk()]);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain(`--app ${appId}`);
    expect(r.stdout).toContain(`--testers ${owner} `);
  });

  it("許可していない宛先は断る", () => {
    const r = run({ ...base, FAD_TESTERS: `${owner},someone@example.com` }, [dummyApk()]);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("someone@example.com");
  });

  it("許可外の宛先が先頭に来ても断る", () => {
    const r = run({ ...base, FAD_TESTERS: `someone@example.com,${owner}` }, [dummyApk()]);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("someone@example.com");
    expect(r.stdout).not.toContain("dry-run");
  });

  it("宛先の大文字と空白は整えてから照らす", () => {
    const r = run({ ...base, FAD_TESTERS: " Owner@Example.com " }, [dummyApk()]);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain(`--testers ${owner} `);
  });

  it("改行を挟んだ宛先は断る", () => {
    const r = run({ ...base, FAD_TESTERS: `${owner},\nsomeone@example.com` }, [dummyApk()]);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("改行");
    expect(r.stdout).not.toContain("dry-run");
  });

  it("宛先が空なら止まる", () => {
    for (const testers of ["", ",", " , "]) {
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

describe("fad-owner.ts", () => {
  const tester = (email: string) => ({ name: `projects/1/testers/${email}` });

  it("ハッシュの合う 1 人だけを選び、居なければ止まる", () => {
    const list = [tester("100%someone@example.com"), tester("Owner@Example.com")];
    // 登録に大文字があっても、返すのは小文字。公開ログで伏せる文字列が、送る側とそろう。
    expect(pickOwner(list, sha256(owner))).toBe(owner);
    expect(() => pickOwner([tester("someone@example.com")], sha256(owner))).toThrow(
      "持ち主が居ない",
    );
  });

  it("送る側のスクリプトと同じ持ち主を指す", () => {
    expect(readFileSync(script, "utf8")).toContain(`ALLOWED_TESTER_SHA256="${OWNER_SHA256}"`);
  });
});
