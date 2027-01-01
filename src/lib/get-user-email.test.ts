import { describe, expect, it } from "vitest";

import { getUserEmail, LOCAL_USER_EMAIL } from "../../functions/api/[[route]]";

const createContext = (
  headers: Record<string, string | undefined>,
  env: Record<string, string | undefined> = {},
) => ({
  req: { header: (key: string) => headers[key] },
  env: {
    AUTH_TOKEN: env.AUTH_TOKEN ?? "expected-token",
    AUTH_SIGNING_KEY: env.AUTH_SIGNING_KEY,
    BASIC_AUTH_USER: env.BASIC_AUTH_USER,
    BASIC_AUTH_PASS: env.BASIC_AUTH_PASS,
    LOCAL_AUTH_BYPASS: env.LOCAL_AUTH_BYPASS,
  },
});

describe("getUserEmail", () => {
  // 値を取り違えると本人のデータと結び付かなくなる。アドレスは公開の場所に増やさないのでハッシュで固定する。
  it("keeps the shared local identity unchanged", async () => {
    const digest = await crypto.subtle.digest(
      "SHA-256",
      new TextEncoder().encode(LOCAL_USER_EMAIL),
    );
    const hex = Array.from(new Uint8Array(digest), (byte) =>
      byte.toString(16).padStart(2, "0"),
    ).join("");

    expect(hex).toBe("092b408fcee402a74d29ad220e808b97309c49c3a4a6a7eb4c7edb33e871d0ef");
  });

  it("returns the shared local identity when the bearer token matches AUTH_TOKEN", async () => {
    await expect(
      getUserEmail(createContext({ Authorization: "Bearer expected-token" })),
    ).resolves.toBe(LOCAL_USER_EMAIL);
  });

  it("returns null when the bearer token does not match AUTH_TOKEN", async () => {
    await expect(
      getUserEmail(createContext({ Authorization: "Bearer wrong-token" })),
    ).resolves.toBe(null);
  });

  it("authorizes API requests with Basic auth as the single operator", async () => {
    await expect(
      getUserEmail(
        createContext(
          { Authorization: `Basic ${btoa("user:pass")}` },
          { BASIC_AUTH_USER: "user", BASIC_AUTH_PASS: "pass" },
        ),
      ),
    ).resolves.toBe(LOCAL_USER_EMAIL);
  });

  it("does not trust the Host header for local authentication bypass", async () => {
    await expect(getUserEmail(createContext({ Host: "localhost" }))).resolves.toBe(null);
  });

  it("returns the shared local identity when LOCAL_AUTH_BYPASS is set to 1", async () => {
    await expect(getUserEmail(createContext({}, { LOCAL_AUTH_BYPASS: "1" }))).resolves.toBe(
      LOCAL_USER_EMAIL,
    );
  });

  it("ignores LOCAL_AUTH_BYPASS values other than 1", async () => {
    await expect(getUserEmail(createContext({}, { LOCAL_AUTH_BYPASS: "true" }))).resolves.toBe(
      null,
    );
  });
});
