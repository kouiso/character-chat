import {
  CharacterConflictError,
  CharacterAlreadyCreatedError,
  CharacterIdTakenError,
  CharacterVersionNotFoundError,
  MinorContentError,
} from "@v2/db";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import {
  handleCharacterRequest,
  handleCharacterRestoreRequest,
  handleCharacterVersionRequest,
  handleCharacterVersionsRequest,
  handleCharactersRequest,
} from "./api-characters";
import { toCharacterDisplay } from "./characters";

import type * as Db from "@v2/db";
import type * as Identity from "./identity";

const validContent = (name = "入力") => ({
  name,
  personality: "落ち着いた人柄",
  speechStyle: "短く話す",
  greeting: "こんにちは。",
  privateNotes: "所有者だけのメモ",
});

const mocks = vi.hoisted(() => ({
  createDb: vi.fn(() => ({ database: true })),
  ensureLocalUser: vi.fn(),
  createCharacterWithVersion: vi.fn(),
  createCharacterOnce: vi.fn(),
  updateCharacterWithVersion: vi.fn(),
  restoreCharacterVersion: vi.fn(),
  readCharacterDetail: vi.fn(),
  readCharacterVersion: vi.fn(),
  listCharacterVersions: vi.fn(),
  resolveEditorUserId: vi.fn(async () => "local"),
  getPlatform: vi.fn(
    async (): Promise<{
      env: { DB: unknown; BUCKET?: { head(key: string): Promise<unknown> } };
    }> => ({
      env: { DB: {} },
    }),
  ),
  cleanupUnreferencedAvatarObjects: vi.fn(async () => undefined),
  reportFailure: vi.fn(),
  runAfterResponse: vi.fn(),
}));

vi.mock("@v2/db", async (importOriginal) => ({
  ...(await importOriginal<typeof Db>()),
  createDb: mocks.createDb,
  ensureLocalUser: mocks.ensureLocalUser,
  createCharacterWithVersion: mocks.createCharacterWithVersion,
  createCharacterOnce: mocks.createCharacterOnce,
  updateCharacterWithVersion: mocks.updateCharacterWithVersion,
  restoreCharacterVersion: mocks.restoreCharacterVersion,
  readCharacterDetail: mocks.readCharacterDetail,
  readCharacterVersion: mocks.readCharacterVersion,
  listCharacterVersions: mocks.listCharacterVersions,
}));

vi.mock("./identity", async (importOriginal) => ({
  ...(await importOriginal<typeof Identity>()),
  resolveEditorUserId: mocks.resolveEditorUserId,
}));

vi.mock("./avatar-cleanup", () => ({
  cleanupUnreferencedAvatarObjects: mocks.cleanupUnreferencedAvatarObjects,
  isUploadedAvatarRef: (ref: string) => /^local\/[0-9a-f-]+\.(?:png|jpg|webp|gif)$/.test(ref),
}));

vi.mock("./log", () => ({
  reportFailure: mocks.reportFailure,
}));

vi.mock("./platform", () => ({
  getPlatform: mocks.getPlatform,
  runAfterResponse: mocks.runAfterResponse,
}));

const jsonRequest = (method: string, body: unknown) =>
  new Request("https://example.test/api/characters", {
    method,
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

describe("character REST handlers", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getPlatform.mockResolvedValue({ env: { DB: {} } });
    mocks.resolveEditorUserId.mockResolvedValue("local");
  });

  it("creates with the server owner and returns a private no-store response", async () => {
    mocks.createCharacterWithVersion.mockResolvedValue({
      id: "character-1",
      revision: 1,
      versionId: "version-1",
    });
    const response = await handleCharactersRequest(
      jsonRequest("POST", { ...validContent(), userId: "attacker" }),
    );
    expect(response.status).toBe(201);
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(await response.json()).toEqual({
      id: "character-1",
      revision: 1,
      versionId: "version-1",
    });
    expect(mocks.createCharacterWithVersion).toHaveBeenCalledWith(
      { database: true },
      "local",
      expect.objectContaining({ name: "入力" }),
    );
    expect(mocks.ensureLocalUser).toHaveBeenCalledWith({ database: true });
    expect(mocks.ensureLocalUser.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.createCharacterWithVersion.mock.invocationCallOrder[0],
    );
    expect(mocks.cleanupUnreferencedAvatarObjects).toHaveBeenCalledOnce();
  });

  const withCreateId = (createId: string) => {
    const request = jsonRequest("POST", validContent());
    request.headers.set("idempotency-key", createId);
    return request;
  };

  it("作成 ID がある時は、その ID で 1 回だけ作る", async () => {
    const createId = "00000000-0000-4000-8000-000000000002";
    mocks.createCharacterOnce.mockResolvedValue({ id: createId, revision: 1, versionId: "v" });
    const response = await handleCharactersRequest(withCreateId(createId));
    expect(response.status).toBe(201);
    expect(mocks.createCharacterOnce).toHaveBeenCalledWith(
      { database: true },
      "local",
      createId,
      expect.objectContaining({ name: "入力" }),
    );
    expect(mocks.createCharacterWithVersion).not.toHaveBeenCalled();
  });

  it("他人の子と同じ作成 ID は、中身を返さず断る", async () => {
    mocks.createCharacterOnce.mockRejectedValue(new CharacterIdTakenError());
    const response = await handleCharactersRequest(
      withCreateId("00000000-0000-4000-8000-000000000002"),
    );
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ message: "このキャラクターは操作できません。" });
  });

  it("同じ作成 ID の違う中身は 409 と code で断る", async () => {
    mocks.createCharacterOnce.mockRejectedValue(new CharacterAlreadyCreatedError());
    const response = await handleCharactersRequest(
      withCreateId("00000000-0000-4000-8000-000000000002"),
    );
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({
      code: "already_created",
      message: "この子はすでに作られています。",
    });
  });

  it("形の違う作成 ID は受け付けない", async () => {
    expect((await handleCharactersRequest(withCreateId("../x"))).status).toBe(422);
    expect(mocks.createCharacterOnce).not.toHaveBeenCalled();
    expect(mocks.createCharacterWithVersion).not.toHaveBeenCalled();
  });

  it.each([
    [40, 201, 1],
    [41, 422, 0],
  ])("名前が %i 文字の作成は %i を返す", async (length, status, calls) => {
    mocks.createCharacterWithVersion.mockResolvedValue({
      id: "character-1",
      revision: 1,
      versionId: "version-1",
    });
    const response = await handleCharactersRequest(
      jsonRequest("POST", validContent("あ".repeat(length))),
    );
    expect(response.status).toBe(status);
    expect(mocks.createCharacterWithVersion).toHaveBeenCalledTimes(calls);
  });

  it("rejects cross-site and non-JSON mutations", async () => {
    const crossOrigin = new Request("https://example.test/api/characters", {
      method: "POST",
      headers: { origin: "https://attacker.test", "content-type": "application/json" },
      body: JSON.stringify(validContent()),
    });
    const crossSite = new Request("https://example.test/api/characters", {
      method: "POST",
      headers: { "sec-fetch-site": "cross-site", "content-type": "application/json" },
      body: JSON.stringify(validContent()),
    });
    const textBody = new Request("https://example.test/api/characters", {
      method: "POST",
      headers: { "content-type": "text/plain" },
      body: JSON.stringify(validContent()),
    });
    expect((await handleCharactersRequest(crossOrigin)).status).toBe(403);
    expect((await handleCharactersRequest(crossSite)).status).toBe(403);
    expect((await handleCharactersRequest(textBody)).status).toBe(415);
    expect(mocks.createCharacterWithVersion).not.toHaveBeenCalled();

    mocks.createCharacterWithVersion.mockResolvedValue({
      id: "character-1",
      revision: 1,
      versionId: "version-1",
    });
    const sameOrigin = new Request("https://example.test/api/characters", {
      method: "POST",
      headers: { origin: "https://example.test", "content-type": "application/json" },
      body: JSON.stringify(validContent()),
    });
    expect((await handleCharactersRequest(sameOrigin)).status).toBe(201);
    expect(mocks.createCharacterWithVersion).toHaveBeenCalledOnce();
  });

  it("rejects cross-origin updates and non-JSON restores", async () => {
    const update = new Request("https://example.test/api/characters/character-1", {
      method: "PUT",
      headers: { origin: "https://attacker.test", "content-type": "application/json" },
      body: JSON.stringify({ expectedRevision: 1, content: validContent() }),
    });
    const restore = new Request("https://example.test/api/characters/character-1/restore", {
      method: "POST",
      headers: { "content-type": "text/plain" },
      body: JSON.stringify({ versionId: "version-1", expectedRevision: 1 }),
    });
    expect((await handleCharacterRequest("character-1", update)).status).toBe(403);
    expect((await handleCharacterRestoreRequest("character-1", restore)).status).toBe(415);
    expect(mocks.updateCharacterWithVersion).not.toHaveBeenCalled();
    expect(mocks.restoreCharacterVersion).not.toHaveBeenCalled();
  });

  it("rejects saving an uploaded avatar whose object was already cleaned", async () => {
    const avatarRef = "local/00000000-0000-4000-8000-000000000001.png";
    const head = vi.fn(async () => null);
    mocks.getPlatform.mockResolvedValue({ env: { DB: {}, BUCKET: { head } } });

    const created = await handleCharactersRequest(
      jsonRequest("POST", { ...validContent(), avatarRef }),
    );
    expect(created.status).toBe(409);
    expect(await created.text()).toContain("画像を選び直してください");
    expect(mocks.createCharacterWithVersion).not.toHaveBeenCalled();

    const updated = await handleCharacterRequest(
      "character-1",
      jsonRequest("PUT", {
        expectedRevision: 1,
        content: { ...validContent(), avatarRef },
      }),
    );
    expect(updated.status).toBe(409);
    expect(mocks.updateCharacterWithVersion).not.toHaveBeenCalled();
    expect(head).toHaveBeenCalledWith(`avatars/${avatarRef}`);
  });

  it("allows saving an uploaded avatar while its object exists", async () => {
    const avatarRef = "local/00000000-0000-4000-8000-000000000002.png";
    const head = vi.fn(async () => ({ key: `avatars/${avatarRef}` }));
    mocks.getPlatform.mockResolvedValue({ env: { DB: {}, BUCKET: { head } } });
    mocks.createCharacterWithVersion.mockResolvedValue({
      id: "character-1",
      revision: 1,
      versionId: "version-1",
    });

    const response = await handleCharactersRequest(
      jsonRequest("POST", { ...validContent(), avatarRef }),
    );
    expect(response.status).toBe(201);
    expect(mocks.createCharacterWithVersion).toHaveBeenCalledOnce();
  });

  it("rejects restore when the version avatar object was already cleaned", async () => {
    const avatarRef = "local/00000000-0000-4000-8000-000000000003.png";
    mocks.getPlatform.mockResolvedValue({
      env: { DB: {}, BUCKET: { head: vi.fn(async () => null) } },
    });
    mocks.readCharacterVersion.mockResolvedValueOnce({
      id: "version-1",
      version: 1,
      content: { ...validContent(), avatarRef },
      createdAt: 10,
    });

    const response = await handleCharacterRestoreRequest(
      "character-1",
      jsonRequest("POST", { versionId: "version-1", expectedRevision: 2 }),
    );
    expect(response.status).toBe(409);
    expect(mocks.restoreCharacterVersion).not.toHaveBeenCalled();
  });

  it("rejects malformed JSON and invalid character IDs", async () => {
    const malformed = new Request("https://example.test/api/characters", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{",
    });
    expect((await handleCharactersRequest(malformed)).status).toBe(422);
    expect((await handleCharactersRequest(jsonRequest("POST", {}))).status).toBe(422);
    expect(
      (await handleCharacterRequest("x".repeat(121), new Request("https://x.test"))).status,
    ).toBe(422);
    expect(
      (
        await handleCharacterRequest(
          "character-1",
          jsonRequest("PUT", {
            expectedRevision: -1,
            content: validContent(),
          }),
        )
      ).status,
    ).toBe(422);
    expect(mocks.createCharacterWithVersion).not.toHaveBeenCalled();
  });

  it("maps owner detail, missing resources, conflicts, and storage failures", async () => {
    mocks.readCharacterDetail.mockResolvedValueOnce({
      id: "character-1",
      revision: 1,
      currentVersionId: "version-1",
      ownerUserId: "local",
      content: { name: "private", privateNotes: "秘密" },
    });
    const detail = await handleCharacterRequest("character-1", new Request("https://x.test"));
    expect(detail.status).toBe(200);
    expect(detail.headers.get("cache-control")).toContain("no-store");
    expect(await detail.json()).toMatchObject({ content: { privateNotes: "秘密" } });

    mocks.readCharacterDetail.mockResolvedValueOnce(null);
    expect((await handleCharacterRequest("missing", new Request("https://x.test"))).status).toBe(
      404,
    );
    mocks.updateCharacterWithVersion.mockRejectedValueOnce(new CharacterConflictError());
    expect(
      (
        await handleCharacterRequest(
          "character-1",
          jsonRequest("PUT", {
            expectedRevision: 1,
            content: validContent(),
          }),
        )
      ).status,
    ).toBe(409);
    mocks.readCharacterDetail.mockRejectedValueOnce(new Error("private storage detail"));
    const unavailable = await handleCharacterRequest("character-1", new Request("https://x.test"));
    expect(unavailable.status).toBe(503);
    expect(await unavailable.text()).not.toContain("private storage detail");
    mocks.readCharacterDetail.mockRejectedValueOnce(new z.ZodError([]));
    expect(
      (await handleCharacterRequest("character-1", new Request("https://x.test"))).status,
    ).toBe(503);
  });

  it("serves version metadata and content only for valid owner reads", async () => {
    mocks.listCharacterVersions.mockResolvedValue({
      currentVersionId: "version-2",
      versions: [{ id: "version-2", version: 2, createdAt: 10 }],
      history: [],
    });
    expect(
      (await handleCharacterVersionsRequest("character-1", new Request("https://x.test"))).status,
    ).toBe(200);
    mocks.readCharacterVersion.mockResolvedValueOnce({
      id: "version-2",
      version: 2,
      content: { name: "テストキャラクター", privateNotes: "所有者専用" },
      createdAt: 10,
    });
    const version = await handleCharacterVersionRequest(
      "character-1",
      "version-2",
      new Request("https://x.test"),
    );
    expect(await version.json()).toMatchObject({ content: { privateNotes: "所有者専用" } });
    mocks.readCharacterVersion.mockResolvedValueOnce(null);
    expect(
      (
        await handleCharacterVersionRequest(
          "character-1",
          "version-other",
          new Request("https://x.test"),
        )
      ).status,
    ).toBe(404);
  });

  it("restores immutable versions and maps missing-version errors", async () => {
    mocks.restoreCharacterVersion.mockResolvedValueOnce({
      revision: 3,
      versionId: "version-1",
    });
    const restored = await handleCharacterRestoreRequest(
      "character-1",
      jsonRequest("POST", { versionId: "version-1", expectedRevision: 2 }),
    );
    expect(restored.status).toBe(200);
    expect(await restored.json()).toEqual({
      id: "character-1",
      revision: 3,
      versionId: "version-1",
    });
    mocks.restoreCharacterVersion.mockRejectedValueOnce(new CharacterVersionNotFoundError());
    expect(
      (
        await handleCharacterRestoreRequest(
          "character-1",
          jsonRequest("POST", { versionId: "not-owned", expectedRevision: 2 }),
        )
      ).status,
    ).toBe(404);
  });

  it("passes the resolved legacy owner to all five editor operations", async () => {
    // 移したキャラは名義が旧ユーザーのまま。5 経路とも local 固定だと読み書きが
    // 全部 404 になるので、解決した名義がそのまま渡るかを確かめる。
    mocks.resolveEditorUserId.mockResolvedValue("legacy-owner-9");
    mocks.readCharacterDetail.mockResolvedValue({
      id: "character-9",
      revision: 1,
      currentVersionId: "v1",
      ownerUserId: "legacy-owner-9",
      content: validContent(),
    });
    mocks.updateCharacterWithVersion.mockResolvedValue({ revision: 2, versionId: "v2" });
    mocks.listCharacterVersions.mockResolvedValue({ currentVersionId: "v2", versions: [] });
    mocks.readCharacterVersion.mockResolvedValue({
      id: "v2",
      version: 2,
      content: validContent(),
      createdAt: 10,
    });
    mocks.restoreCharacterVersion.mockResolvedValue({ revision: 3, versionId: "v3" });

    await handleCharacterRequest("character-9", new Request("https://x.test"));
    await handleCharacterRequest(
      "character-9",
      jsonRequest("PUT", { expectedRevision: 1, content: validContent() }),
    );
    await handleCharacterVersionsRequest("character-9", new Request("https://x.test"));
    await handleCharacterVersionRequest("character-9", "v2", new Request("https://x.test"));
    await handleCharacterRestoreRequest(
      "character-9",
      jsonRequest("POST", { versionId: "v1", expectedRevision: 2 }),
    );

    const db = { database: true };
    expect(mocks.readCharacterDetail).toHaveBeenCalledWith(db, "character-9", "legacy-owner-9");
    expect(mocks.updateCharacterWithVersion).toHaveBeenCalledWith(
      db,
      expect.objectContaining({ id: "character-9", userId: "legacy-owner-9" }),
    );
    expect(mocks.listCharacterVersions).toHaveBeenCalledWith(db, "character-9", "legacy-owner-9");
    expect(mocks.readCharacterVersion).toHaveBeenCalledWith(
      db,
      expect.objectContaining({
        characterId: "character-9",
        versionId: "v2",
        userId: "legacy-owner-9",
      }),
    );
    expect(mocks.restoreCharacterVersion).toHaveBeenCalledWith(
      db,
      expect.objectContaining({
        id: "character-9",
        userId: "legacy-owner-9",
        versionId: "v1",
        expectedRevision: 2,
      }),
    );
    expect(mocks.resolveEditorUserId).toHaveBeenCalledWith({}, db, "character-9");
    expect(mocks.cleanupUnreferencedAvatarObjects).toHaveBeenCalledTimes(2);
  });
});

describe("public character display DTO", () => {
  it("returns only id and name, never the prompt that mirrors private notes", () => {
    const display = toCharacterDisplay({
      id: "character-1",
      name: "表示名",
      systemPrompt: "【演出メモ】秘密の内容",
      privateNotes: "秘密の内容",
    });
    expect(display).toEqual({ id: "character-1", name: "表示名" });
    expect(JSON.stringify(display)).not.toContain("秘密");
  });

  it("18 歳未満の内容の保存は 422 と理由を返す", async () => {
    mocks.createCharacterWithVersion.mockRejectedValue(new MinorContentError("17歳"));
    const response = await handleCharactersRequest(jsonRequest("POST", validContent()));
    expect(response.status).toBe(422);
    expect(await response.json()).toEqual({
      message: "未成年を思わせる表現「17歳」が含まれているため保存できません",
    });
  });

  it("18 歳未満の版へ戻すと 422 と理由を返す", async () => {
    mocks.restoreCharacterVersion.mockRejectedValue(new MinorContentError("17歳"));
    const response = await handleCharacterRestoreRequest(
      "character-1",
      jsonRequest("POST", { versionId: "v1", expectedRevision: 1 }),
    );
    expect(response.status).toBe(422);
    expect(await response.json()).toEqual({
      message: "未成年を思わせる表現「17歳」が含まれているため保存できません",
    });
  });
});
