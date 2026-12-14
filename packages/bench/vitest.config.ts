import { defineConfig } from "vitest/config";

// root の vitest.config.ts は packages/** を include から外しとる（意図的）ので、
// @v2/bench 自身のテストは自分専用の config で回す。
// memory recall の各 test は独立した D1 と workerd を持つ。全部を同時に起こすと
// 4vCPU の CI でメモリを食いすぎるので、並列度は 3 に絞る。
export default defineConfig({
  test: {
    environment: "node",
    include: ["src/**/*.test.ts"],
    maxConcurrency: 3,
  },
});
