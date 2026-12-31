// 向き先の指定がある時は、本物の OpenRouter へ 1 度も届かない。通信は身代わりで受ける。
import { afterEach, describe, expect, it, vi } from "vitest";

import { realParts } from "./memory-recall-check";
import { fetchOpenRouterPrices } from "./openrouter-price";

const MOCK = "http://openrouter.invalid/api/v1";
const REAL = "https://openrouter.ai/api/v1";

const fakeFetch = () => vi.fn<typeof fetch>(async () => Response.json({ data: [] }));
const urlOf = (input: Parameters<typeof fetch>[0]): string =>
  input instanceof Request ? input.url : String(input);

afterEach(() => vi.unstubAllGlobals());

describe("bench の OpenRouter の向き先", () => {
  it.each([
    { name: "指定あり", value: MOCK, base: MOCK },
    { name: "空", value: "", base: REAL },
    { name: "未指定", value: undefined, base: REAL },
  ])("価格表: $name", async ({ value, base }) => {
    const fetchImpl = fakeFetch();
    await fetchOpenRouterPrices({ V2_OPENROUTER_BASE_URL: value }, fetchImpl);
    expect(fetchImpl.mock.calls.map(([input]) => urlOf(input))).toEqual([`${base}/models`]);
  });

  it("想起試験台は価格表も会話のモデルも指定先へ送る", async () => {
    const fetchImpl = fakeFetch();
    vi.stubGlobal("fetch", fetchImpl);
    const parts = await realParts({ mode: "real" } as Parameters<typeof realParts>[0], {
      OPENROUTER_API_KEY: "test-key",
      V2_OPENROUTER_BASE_URL: MOCK,
    });
    // 応答の中身は見ない。届き先だけを確かめる
    await parts
      .makeExtractionModel()
      .invoke("x", { signal: AbortSignal.timeout(2_000) })
      .catch(() => {});

    const urls = fetchImpl.mock.calls.map(([input]) => urlOf(input));
    expect(urls).toContain(`${MOCK}/models`);
    expect(urls).toContain(`${MOCK}/chat/completions`);
    expect(urls.filter((url) => !url.startsWith(MOCK))).toEqual([]);
  });
});
