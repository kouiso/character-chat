// v2 のテストを、時間の支配的な bench とそれ以外の 2 系統で並行する。
// pnpm --parallel だと全 package が同時に立ち上がり、CI の限られた CPU を
// worker 数が大きく超える。直列を残したまま 2 系統だけに絞り、
// bench の重い試験と他 package を重ねる。
import { spawn } from "node:child_process";

const pnpm = process.platform === "win32" ? "pnpm.cmd" : "pnpm";

const lanes = [
  {
    name: "bench",
    args: ["--filter", "@v2/bench", "run", "test"],
  },
  {
    name: "app-and-packages",
    args: [
      "-r",
      "--no-bail",
      "--workspace-concurrency=1",
      "--filter",
      "@v2/app",
      "--filter",
      "@v2/cf",
      "--filter",
      "@v2/db",
      "--filter",
      "@v2/engine",
      "--filter",
      "@v2/judge",
      "--filter",
      "@v2/prompt",
      "run",
      "test",
    ],
  },
];

const runLane = ({ name, args }) =>
  new Promise((resolve) => {
    const child = spawn(pnpm, args, { stdio: "inherit", shell: process.platform === "win32" });
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      resolve({ name, ...result });
    };
    child.once("error", (error) => {
      console.error(`${name}: failed to start: ${error.message}`);
      finish({ code: 1 });
    });
    child.once("exit", (code, signal) => finish({ code, signal }));
  });

const results = await Promise.all(lanes.map(runLane));
const failures = results.filter((result) => result.code !== 0 || result.signal);
for (const failure of failures) {
  console.error(
    `${failure.name}: failed (${failure.signal ? `signal ${failure.signal}` : `exit ${failure.code}`})`,
  );
}
process.exit(failures.length === 0 ? 0 : 1);
