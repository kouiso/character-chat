// @vitest-environment node
// 「描き直す」の送る前の確認。上流は呼ばず、偽の fetch で数える。
import { afterEach, describe, expect, it, vi } from "vitest";

import { drawAvatarImage } from "./avatar-draw";

vi.mock("./log", () => ({ reportFailure: vi.fn(), logEvent: vi.fn() }));

const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
const upstream = () =>
  vi.fn<typeof fetch>(async (input) => {
    const url = String(input);
    if (url.includes("txt2img")) return Response.json({ task_id: "t1" });
    if (url.includes("task-result")) {
      return Response.json({
        task: { task_id: "t1", status: "TASK_STATUS_SUCCEED" },
        images: [{ image_url: "https://mock.test/face.png" }],
      });
    }
    return new Response(png, { headers: { "content-type": "image/png" } });
  });
const env = { NOVITA_API_KEY: "test-key", MOCK_API_BASE: "https://mock.test" };
const look = { hair: "brown", eyes: "", body: "", outfit: "apron" };

afterEach(() => vi.unstubAllGlobals());

describe("drawAvatarImage", () => {
  it("見た目の欄を指示に入れて 1 枚描く", async () => {
    const fetchMock = upstream();
    vi.stubGlobal("fetch", fetchMock);
    const result = await drawAvatarImage(env, look);
    expect(result).toEqual({ ok: true, bytes: png });
    expect(String(fetchMock.mock.calls[0]?.[1]?.body)).toContain("brown hair");
    expect(String(fetchMock.mock.calls[0]?.[1]?.body)).toContain(
      '"negative_prompt":"child, underage',
    );
  });

  it("18歳未満を思わせる値は 422 で、上流へ 1 回も送らない", async () => {
    const fetchMock = upstream();
    vi.stubGlobal("fetch", fetchMock);
    const result = await drawAvatarImage(env, { ...look, body: "17歳" });
    expect(result.ok ? 200 : result.response.status).toBe(422);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("予備の上流へ切り替える時も、指定した向き先へ送る", async () => {
    const urls: string[] = [];
    const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
      const url = String(input);
      urls.push(url);
      if (url.includes("txt2img")) return new Response("down", { status: 400 });
      if (url === "https://runware.mock.test/v1") {
        const tasks = JSON.parse(String(init?.body)) as { taskType: string; taskUUID?: string }[];
        const { taskType, taskUUID } = tasks[1] ?? {};
        return Response.json({
          data:
            taskType === "getResponse"
              ? [
                  {
                    taskType: "imageInference",
                    taskUUID,
                    imageURL: "https://runware.mock.test/face.png",
                  },
                ]
              : [],
        });
      }
      return new Response(png, { headers: { "content-type": "image/png" } });
    });
    vi.stubGlobal("fetch", fetchMock);
    const result = await drawAvatarImage(
      { ...env, RUNWARE_API_KEY: "test-key", RUNWARE_API_BASE: "https://runware.mock.test" },
      look,
    );
    expect(result).toEqual({ ok: true, bytes: png });
    expect(urls.every((url) => new URL(url).hostname.endsWith("mock.test"))).toBe(true);
  });

  it("見た目が空なら送らない", async () => {
    const fetchMock = upstream();
    vi.stubGlobal("fetch", fetchMock);
    const result = await drawAvatarImage(env, {});
    expect(result.ok ? 200 : result.response.status).toBe(400);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
