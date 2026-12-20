// @vitest-environment node
// 本番の画面は Workers で SSR し、サーバの束は全部の部品を起動時に読み込む。
// Capacitor の部品には入口を読んだだけで window に触る物があり（text-to-speech）、入れると全ページが 500 になる。
// Vitest は部品の CJS 側を読むので落ちず、型・lint・試験では見つからない。部品は型だけを読み、
// 呼び口は registerPlugin で作る決まりを、ここで固定する（#462）。
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

const srcDir = fileURLToPath(new URL("..", import.meta.url));
// 同梱の最初の画面（native-shell）はアプリの中だけで動き、SSR に入らない。
const NATIVE_ONLY_DIR = join(srcDir, "native");

const sourceFiles = (dir: string): string[] =>
  readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (path === NATIVE_ONLY_DIR) return [];
    if (statSync(path).isDirectory()) return sourceFiles(path);
    return /\.(ts|tsx)$/.test(name) && !/\.test\.(ts|tsx)$/.test(name) ? [path] : [];
  });

// `import type { … } from "@capacitor-community/…"` 以外の読み込み（値の import・副作用の import・動的 import）。
const VALUE_IMPORT =
  /(?:import\s+(?!type\b)[^;]*?from\s*|import\s*\(\s*|import\s+)["']@capacitor-community\//;

describe("Capacitor の部品の読み込み", () => {
  it("SSR に入る画面の側では、部品を型としてだけ読む", () => {
    const offenders = sourceFiles(srcDir)
      .filter((path) => VALUE_IMPORT.test(readFileSync(path, "utf8")))
      .map((path) => relative(srcDir, path));
    expect(offenders).toEqual([]);
  });

  it("値の読み込みを見落とさない", () => {
    expect(
      VALUE_IMPORT.test('import { TextToSpeech } from "@capacitor-community/text-to-speech";'),
    ).toBe(true);
    expect(VALUE_IMPORT.test('import "@capacitor-community/text-to-speech";')).toBe(true);
    expect(VALUE_IMPORT.test('await import("@capacitor-community/text-to-speech")')).toBe(true);
    expect(
      VALUE_IMPORT.test(
        'import type { TextToSpeechPlugin } from "@capacitor-community/text-to-speech";',
      ),
    ).toBe(false);
  });
});
