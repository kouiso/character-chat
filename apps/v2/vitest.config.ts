import viteReact from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

import { FRESH_LOCAL_D1_TIMEOUT_MS } from "../../packages/db/src/test/local-d1";

// tanstackStart() プラグインは無し（ルートジェネレータがファイル走査で routeTree.gen.ts を
// 要求し、テスト実行のたびに副作用が出るのを避けるため）。テストは component/ の純粋な
// React コンポーネントだけを対象にする。
export default defineConfig({
  plugins: [viteReact()],
  test: {
    environment: "jsdom",
    setupFiles: ["./src/test/setup.ts"],
    include: ["src/**/*.test.tsx", "src/**/*.test.ts"],
    // openLocalD1 は実行枠（VITEST_POOL_ID）ごとに sqlite を分けるので、ファイル並列でも
    // 同じ store を掴まない。最初に migration を当てる枠がどのファイルでも時間切れにならんよう、
    // packages/db と同じだけ hook を延ばす。
    globalSetup: ["../../packages/db/src/test/global-setup.ts"],
    fileParallelism: true,
    maxWorkers: 4,
    hookTimeout: FRESH_LOCAL_D1_TIMEOUT_MS,
    testTimeout: 60_000,
  },
});
