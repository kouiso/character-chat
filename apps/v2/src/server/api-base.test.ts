// 向き先の差し替えは、空なら本来の上流、値があればモック。通信は身代わりで受ける。
// @vitest-environment node
import { describe, expect, it, vi } from "vitest";

import { createNovitaClient } from "./image-novita";
import { createRunwareClient } from "./image-runware";
import { runwareCall } from "./video-generation";

const fakeFetch = () => vi.fn<typeof fetch>(async () => Response.json({ data: [] }));

const CASES = [
  { name: "空", value: "", novita: "https://api.novita.ai", runware: "https://api.runware.ai" },
  {
    name: "指定あり",
    value: "http://mock.invalid",
    novita: "http://mock.invalid",
    runware: "http://mock.invalid",
  },
  {
    name: "未指定",
    value: undefined,
    novita: "https://api.novita.ai",
    runware: "https://api.runware.ai",
  },
];

describe("上流の向き先", () => {
  it.each(CASES)("Novita: $name", async ({ value, novita }) => {
    const fetchImpl = fakeFetch();
    const client = createNovitaClient({ apiKey: "test-key", apiBase: value, fetchImpl });
    // 応答の中身はここでは見ない。届き先だけを確かめる
    await client.taskResult("t1").catch(() => {});
    expect(String(fetchImpl.mock.calls[0]?.[0])).toContain(`${novita}/v3/async/`);
  });

  it.each(CASES)("Runware の画像: $name", async ({ value, runware }) => {
    const fetchImpl = fakeFetch();
    const client = createRunwareClient({ apiKey: "test-key", apiBase: value, fetchImpl });
    await client.taskResult("runware-t1").catch(() => {});
    expect(fetchImpl.mock.calls[0]?.[0]).toBe(`${runware}/v1`);
  });

  it("Runware の画像: 指定の末尾の / は重ねない", async () => {
    const fetchImpl = fakeFetch();
    const client = createRunwareClient({
      apiKey: "test-key",
      apiBase: "http://mock.invalid/",
      fetchImpl,
    });
    await client.taskResult("runware-t1").catch(() => {});
    expect(fetchImpl.mock.calls[0]?.[0]).toBe("http://mock.invalid/v1");
  });

  it.each(CASES)("Runware の動画: $name", async ({ value, runware }) => {
    const fetchImpl = fakeFetch();
    const env = { RUNWARE_API_KEY: "test-key", RUNWARE_API_BASE: value };
    await runwareCall(env, fetchImpl, { taskType: "getResponse" });
    expect(fetchImpl.mock.calls[0]?.[0]).toBe(`${runware}/v1`);
  });
});
