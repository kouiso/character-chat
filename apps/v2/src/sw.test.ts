// @vitest-environment node
// Service Worker を手元の模擬の self で動かす。本物の通知は送らない。
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";

const load = () => {
  const handlers = new Map<string, (event: unknown) => void>();
  const self = {
    addEventListener: (type: string, handler: (event: unknown) => void) =>
      handlers.set(type, handler),
    skipWaiting: vi.fn(),
    clients: { claim: vi.fn() },
    registration: { showNotification: vi.fn() },
  };
  new Function("self", readFileSync(resolve(__dirname, "../public/sw.js"), "utf8"))(self);
  return { self, emit: (type: string, event: unknown) => handlers.get(type)?.(event) };
};

describe("sw.js", () => {
  it("入れただけでは入れ替えず、画面から頼まれた時に入れ替える", () => {
    const { self, emit } = load();
    emit("install", {});
    emit("message", { data: { type: "other" } });
    expect(self.skipWaiting).not.toHaveBeenCalled();
    emit("message", { data: { type: "SKIP_WAITING" } });
    expect(self.skipWaiting).toHaveBeenCalledTimes(1);
  });

  it("版を聞かれたら、build が書いた印を返す", () => {
    const { emit } = load();
    const port = { postMessage: vi.fn() };
    emit("message", { data: { type: "BUILD_ID" }, ports: [port] });
    expect(port.postMessage).toHaveBeenCalledWith("__BUILD_ID__");
  });

  it("届いた payload の文だけを通知に出す", () => {
    const { self, emit } = load();
    const payload = { title: "燈", body: "新しいメッセージがあります", url: "/chat/c1", tag: "x" };
    emit("push", { data: { json: () => payload }, waitUntil: () => {} });
    expect(self.registration.showNotification).toHaveBeenCalledWith(
      "燈",
      expect.objectContaining({ body: "新しいメッセージがあります", data: { url: "/chat/c1" } }),
    );
  });
});
