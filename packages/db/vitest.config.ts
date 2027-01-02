import { defineConfig } from "vitest/config";

import { FRESH_LOCAL_D1_TIMEOUT_MS } from "./src/test/local-d1";

// root の vitest.config.ts は packages/** を include から外しとる（意図的）ので、
// @v2/db 自身のテストは自分専用の config で回す。
// D1 を使うテストは hook 内の wrangler migrations apply + getPlatformProxy の初回起動に時間がかかるので hook だけ延ばす。
// openLocalD1 は実行枠（VITEST_POOL_ID）ごとに sqlite を分けるので、ファイル並列でも同じ store を掴まない。
// 経過時間を測る検査（memory-supersession）が別ファイルの migration / miniflare 起動と重なると、
// 問い合わせそのものではなく CPU 待ちで散る。bench lane が全体の律速なので、
// db 内は直列にしても pre-push 全体は伸ばさずに計測を安定させる。
export default defineConfig({
  test: {
    environment: "node",
    include: ["src/**/*.test.ts"],
    globalSetup: ["./src/test/global-setup.ts"],
    fileParallelism: false,
    maxWorkers: 1,
    hookTimeout: FRESH_LOCAL_D1_TIMEOUT_MS,
    testTimeout: 60_000,
  },
});
