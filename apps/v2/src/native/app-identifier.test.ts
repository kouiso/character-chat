// @vitest-environment node
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

const root = fileURLToPath(new URL("../../", import.meta.url));
const read = (file: string) => readFileSync(path.join(root, file), "utf8");

describe("アプリの識別子", () => {
  it("Android・iOS・受け渡し URL を com.characterchat.app へそろえる", () => {
    expect(read("capacitor.config.ts")).toContain('appId: "com.characterchat.app"');
    expect(read("android/app/build.gradle")).toContain('namespace = "com.characterchat.app"');
    expect(read("android/app/build.gradle")).toContain('applicationId "com.characterchat.app"');
    expect(read("android/app/src/main/AndroidManifest.xml")).toContain(
      'android:scheme="com.characterchat.app"',
    );
    expect(read("android/app/src/main/res/values/strings.xml")).toContain(
      '<string name="package_name">com.characterchat.app</string>',
    );
    expect(read("android/app/src/main/res/values/strings.xml")).toContain(
      '<string name="custom_url_scheme">com.characterchat.app</string>',
    );
    expect(
      existsSync(
        path.join(root, "android/app/src/main/java/com/characterchat/app/MainActivity.java"),
      ),
    ).toBe(true);
    expect(read("android/app/src/main/java/com/characterchat/app/MainActivity.java")).toContain(
      "package com.characterchat.app;",
    );
    // Debug と Release の両方に書くので、含むかどうかだけでは片方の食い違いを見逃す。
    const bundleIds = Array.from(
      read("ios/App/App.xcodeproj/project.pbxproj").matchAll(/PRODUCT_BUNDLE_IDENTIFIER = (.*);/g),
      (match) => match[1],
    );
    expect(new Set(bundleIds)).toEqual(new Set(["com.characterchat.app"]));
    expect(read("ios/App/App/Info.plist")).toContain("<string>com.characterchat.app</string>");
    expect(read("src/lib/native-handoff-protocol.ts")).toContain(
      'APP_CALLBACK = "com.characterchat.app://handoff"',
    );
  });

  it("実行に使う設定へ旧識別子を残さない", () => {
    // 移行の記録として doc/v2/native-app.md には旧識別子が残る。ここでは配布と
    // アプリ本体が読む設定だけを見て、古いアプリへ戻す事故を防ぐ。
    for (const file of [
      "capacitor.config.ts",
      "android/app/build.gradle",
      "android/app/src/main/AndroidManifest.xml",
      "android/app/src/main/java/com/characterchat/app/MainActivity.java",
      "android/app/src/main/res/values/strings.xml",
      "ios/App/App.xcodeproj/project.pbxproj",
      "ios/App/App/Info.plist",
      "src/lib/native-handoff-protocol.ts",
    ]) {
      expect(read(file), file).not.toContain("com.kouiso.characterchat");
    }
  });
});
