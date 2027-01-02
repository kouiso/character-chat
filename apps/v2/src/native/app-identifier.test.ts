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
    // 後からの書き直しや applicationIdSuffix は配る識別子を変えるので、指定の行は1つだけを許す。
    expect(
      read("android/app/build.gradle")
        .split("\n")
        .filter((line) => line.includes("applicationId"))
        .map((line) => line.trim()),
    ).toEqual(['applicationId "com.characterchat.app"']);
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
    // Debug と Release の2行だけを許す。行ごと比べるのは、片方の削除や条件付きの上書きも落とすため。
    const bundleIdLines = read("ios/App/App.xcodeproj/project.pbxproj")
      .split("\n")
      .filter((line) => line.includes("PRODUCT_BUNDLE_IDENTIFIER"))
      .map((line) => line.trim());
    expect(bundleIdLines).toEqual([
      "PRODUCT_BUNDLE_IDENTIFIER = com.characterchat.app;",
      "PRODUCT_BUNDLE_IDENTIFIER = com.characterchat.app;",
    ]);
    const infoPlist = read("ios/App/App/Info.plist");
    // 直書きすると Xcode 側の値を変えてもアプリの識別子が追従しない。
    expect(infoPlist).toMatch(
      /<key>CFBundleIdentifier<\/key>\s*<string>\$\(PRODUCT_BUNDLE_IDENTIFIER\)<\/string>/,
    );
    expect(infoPlist).toContain("<string>com.characterchat.app</string>");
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
