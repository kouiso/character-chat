// @vitest-environment node
// POST /api/characters/:id/avatar（取り込み口）の確かめ。D1 はローカル、R2 は Map の模擬。
// アップロードも会話の画像選びも、置いた実体が既存の配信経路（GET avatar）で見えるところまで通す。
import { characterTable, userTable } from "@v2/db";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { openLocalD1, type LocalD1 } from "../../../../packages/db/src/test/local-d1";
import { handleAvatarRequest } from "../routes/api/characters/$id_/avatar";

const store = vi.hoisted(() => ({
  objects: new Map<string, { bytes: Uint8Array; type: string | undefined; uploaded: Date }>(),
}));
const platform = vi.hoisted(() => ({ env: {} as Record<string, unknown> }));
const waitUntilJobs = vi.hoisted(() => ({ jobs: [] as Promise<unknown>[] }));
vi.mock("./platform", () => ({
  getPlatform: async () => platform,
  runAfterResponse: (job: Promise<unknown>) => void waitUntilJobs.jobs.push(job),
}));

const { handleAvatarPost, AVATAR_MAX_BYTES, listAvatarCandidateIds } =
  await import("./avatar-upload");
const { cleanupUnreferencedAvatarObjects } = await import("./avatar-cleanup");
const { handleCharactersRequest } = await import("./api-characters");

const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 1, 2]);
// 画像鍵の形（R2_KEY_PATTERN）に合うよう、メッセージ id は 16 進だけで作る。
const suffix = crypto.randomUUID().slice(0, 8);
const mine = `av-mine-${suffix}`;
const other = `av-other-${suffix}`;
const stranger = `av-stranger-${suffix}`;
const convMine = `av-conv-mine-${suffix}`;
const convOther = `av-conv-other-${suffix}`;
const convStranger = `av-conv-stranger-${suffix}`;
const msgMine = `aa01-${suffix}`;
const msgOtherChar = `aa02-${suffix}`;
const msgStranger = `aa03-${suffix}`;
const msgVideo = `aa04-${suffix}`;
const msgGone = `aa05-${suffix}`;

let local: LocalD1;

const flushWaitUntil = async () => {
  while (waitUntilJobs.jobs.length > 0) await Promise.all(waitUntilJobs.jobs.splice(0));
};

const upload = async (id: string, file: Blob | string | null, name = "a.png") => {
  const form = new FormData();
  if (file !== null) form.set("file", file instanceof Blob ? file : new Blob([file]), name);
  const response = await handleAvatarPost(
    id,
    new Request("https://example.test/x", { method: "POST", body: form }),
  );
  await flushWaitUntil();
  return response;
};
const choose = (id: string, messageId: unknown) =>
  handleAvatarPost(
    id,
    new Request("https://example.test/x", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ messageId }),
    }),
  );
const message = async (response: Response) =>
  ((await response.json()) as { message: string }).message;

describe("顔の絵の取り込み口", () => {
  beforeAll(async () => {
    local = await openLocalD1();
    platform.env = {
      DB: local.d1,
      ASSETS: { fetch: async () => new Response(null, { status: 404 }) },
      BUCKET: {
        put: async (key: string, value: Uint8Array, options?: R2PutOptions) => {
          const meta = options?.httpMetadata;
          store.objects.set(key, {
            bytes: value,
            type: meta && !(meta instanceof Headers) ? meta.contentType : undefined,
            uploaded: new Date(),
          });
        },
        get: async (key: string) => {
          const hit = store.objects.get(key);
          return hit
            ? {
                body: hit.bytes,
                arrayBuffer: async () => hit.bytes.slice().buffer,
                httpMetadata: { contentType: hit.type },
              }
            : null;
        },
        head: async (key: string) => {
          const hit = store.objects.get(key);
          return hit
            ? { size: hit.bytes.byteLength, httpMetadata: { contentType: hit.type } }
            : null;
        },
        delete: async (key: string) => {
          store.objects.delete(key);
        },
        list: async ({
          prefix = "",
          cursor,
          limit = 1000,
        }: {
          prefix?: string;
          cursor?: string;
          limit?: number;
        }) => {
          const keys = [...store.objects.keys()].filter((key) => key.startsWith(prefix)).sort();
          const start = cursor ? Number(cursor) : 0;
          const slice = keys.slice(start, start + limit);
          const end = start + slice.length;
          return {
            objects: slice.map((key) => ({ key, uploaded: store.objects.get(key)?.uploaded })),
            truncated: end < keys.length,
            cursor: String(end),
          };
        },
      },
    };
    await local.db.insert(userTable).values({
      id: stranger,
      email: `${stranger}@example.invalid`,
      createdAt: Date.now(),
    });
    await local.d1
      .prepare(
        "INSERT OR IGNORE INTO user (id, email, created_at) VALUES ('local', 'local@example.invalid', 1)",
      )
      .run();
    for (const [id, userId] of [
      [mine, "local"],
      [other, "local"],
    ] as const) {
      await local.db.insert(characterTable).values({
        id,
        userId,
        name: "検査キャラ",
        systemPrompt: "設定",
        greeting: "こんにちは",
        tags: [],
        avatar: null,
        createdAt: Date.now(),
      });
    }
    const conv = (id: string, userId: string, characterId: string) =>
      local.d1
        .prepare(
          "INSERT INTO v2_conversation (id, user_id, character_id, title, thread_id, prompt_version, created_at, updated_at) VALUES (?, ?, ?, '', ?, 'test', 1, 1)",
        )
        .bind(id, userId, characterId, id)
        .run();
    await conv(convMine, "local", mine);
    await conv(convOther, "local", other);
    await conv(convStranger, stranger, mine);
    let turn = 0;
    const msg = (id: string, convId: string, key: string, active = 1) =>
      local.d1
        .prepare(
          "INSERT INTO v2_message (id, conversation_id, turn, role, content, image_key, active, created_at) VALUES (?, ?, ?, 'assistant', 'x', ?, ?, 1)",
        )
        .bind(id, convId, ++turn, key, active)
        .run();
    await msg(msgMine, convMine, `images/${msgMine}.png`);
    await msg(msgOtherChar, convOther, `images/${msgOtherChar}.png`);
    await msg(msgStranger, convStranger, `images/${msgStranger}.png`);
    await msg(msgVideo, convMine, `videos/${msgVideo}.mp4`);
    await msg(msgGone, convMine, `images/${msgGone}.png`, 0);
    for (const id of [msgMine, msgOtherChar, msgStranger, msgGone]) {
      store.objects.set(`images/${id}.png`, {
        bytes: png,
        type: "image/png",
        uploaded: new Date(),
      });
    }
  }, 300_000);

  afterAll(async () => {
    await local.d1
      .prepare("DELETE FROM v2_message WHERE conversation_id IN (?, ?, ?)")
      .bind(convMine, convOther, convStranger)
      .run();
    await local.d1
      .prepare("DELETE FROM v2_conversation WHERE id IN (?, ?, ?)")
      .bind(convMine, convOther, convStranger)
      .run();
    await local.d1.prepare("DELETE FROM character WHERE id IN (?, ?)").bind(mine, other).run();
    await local.d1.prepare("DELETE FROM user WHERE id = ?").bind(stranger).run();
    await local.dispose();
  });

  const serveSaved = async (id: string, ref: string) => {
    await local.d1.prepare("UPDATE character SET avatar = ? WHERE id = ?").bind(ref, id).run();
    return handleAvatarRequest(id, new Request(`https://example.test/api/characters/${id}/avatar`));
  };
  const serveUnsaved = (id: string, ref: string) =>
    handleAvatarRequest(
      id,
      new Request(
        `https://example.test/api/characters/${id}/avatar?ref=${encodeURIComponent(ref)}`,
      ),
    );

  it("他人の子は「描き直す」が 404 で、上流へ送らない", async () => {
    const theirs = `av-theirs-${suffix}`;
    await local.db.insert(characterTable).values({
      id: theirs,
      userId: stranger,
      name: "検査キャラ",
      systemPrompt: "設定",
      greeting: "こんにちは",
      tags: [],
      avatar: null,
      createdAt: Date.now(),
    });
    const upstream = vi.fn<typeof fetch>(async () => new Response(null, { status: 500 }));
    vi.stubGlobal("fetch", upstream);
    Object.assign(platform.env, { NOVITA_API_KEY: "test-key", MOCK_API_BASE: "https://mock.test" });
    try {
      const response = await handleAvatarPost(
        theirs,
        new Request("https://example.test/x", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ look: { hair: "brown" } }),
        }),
      );
      expect(response.status).toBe(404);
      expect(upstream).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
      await local.d1.prepare("DELETE FROM character WHERE id = ?").bind(theirs).run();
    }
  });

  it("画像をアップロードすると参照が返り、保存前も保存後も顔として配信される", async () => {
    const response = await upload(mine, new Blob([png], { type: "image/png" }));
    expect(response.status).toBe(200);
    const { avatarRef } = (await response.json()) as { avatarRef: string };
    expect(avatarRef).toMatch(/^local\/[\da-f-]+\.png$/);
    const unsaved = await serveUnsaved(mine, avatarRef);
    expect(unsaved.status).toBe(200);
    expect(unsaved.headers.get("content-type")).toBe("image/png");
    expect(new Uint8Array(await unsaved.arrayBuffer())).toEqual(png);
    const served = await serveSaved(mine, avatarRef);
    expect(served.status).toBe(200);
    expect(served.headers.get("content-type")).toBe("image/png");
    expect(new Uint8Array(await served.arrayBuffer())).toEqual(png);
  });

  it("まだ保存していない新規キャラでもアップロードでき、保存前の参照を配信できる", async () => {
    const response = await upload("new", new Blob([png], { type: "image/png" }));
    expect(response.status).toBe(200);
    const { avatarRef } = (await response.json()) as { avatarRef: string };
    const unsaved = await serveUnsaved("new", avatarRef);
    expect(unsaved.status).toBe(200);
    expect(new Uint8Array(await unsaved.arrayBuffer())).toEqual(png);
  });

  it("取り込み直後の未保存の顔は、並行して開いた下書きを守るため残す", async () => {
    const first = await upload("new", new Blob([png], { type: "image/png" }));
    const { avatarRef: firstRef } = (await first.json()) as { avatarRef: string };

    const second = await upload("new", new Blob([png], { type: "image/png" }));
    expect(second.status).toBe(200);
    expect(store.objects.has(`avatars/${firstRef}`)).toBe(true);
  });

  it("保存されなかった前の取り込みは、次の取り込み後に R2 から消える", async () => {
    const first = await upload("new", new Blob([png], { type: "image/png" }));
    const { avatarRef: firstRef } = (await first.json()) as { avatarRef: string };
    const firstObject = store.objects.get(`avatars/${firstRef}`);
    expect(firstObject).toBeDefined();
    if (firstObject) {
      store.objects.set(`avatars/${firstRef}`, {
        ...firstObject,
        uploaded: new Date(Date.now() - 25 * 60 * 60 * 1000),
      });
    }

    const second = await upload("new", new Blob([png], { type: "image/png" }));
    const { avatarRef: secondRef } = (await second.json()) as { avatarRef: string };

    expect(store.objects.has(`avatars/${firstRef}`)).toBe(false);
    expect(store.objects.has(`avatars/${secondRef}`)).toBe(true);
  });

  it("版にも残らない差し替え前の顔は、保存後の掃除で消える", async () => {
    const first = await upload(mine, new Blob([png], { type: "image/png" }));
    const { avatarRef: oldRef } = (await first.json()) as { avatarRef: string };
    await local.d1.prepare("UPDATE character SET avatar = ? WHERE id = ?").bind(oldRef, mine).run();
    const oldObject = store.objects.get(`avatars/${oldRef}`);
    expect(oldObject).toBeDefined();
    if (oldObject) {
      store.objects.set(`avatars/${oldRef}`, {
        ...oldObject,
        uploaded: new Date(Date.now() - 25 * 60 * 60 * 1000),
      });
    }

    const second = await upload(mine, new Blob([png], { type: "image/png" }));
    const { avatarRef: newRef } = (await second.json()) as { avatarRef: string };
    expect(store.objects.has(`avatars/${oldRef}`)).toBe(true);

    await local.d1.prepare("UPDATE character SET avatar = ? WHERE id = ?").bind(newRef, mine).run();
    await cleanupUnreferencedAvatarObjects(
      platform.env as Parameters<typeof cleanupUnreferencedAvatarObjects>[0],
    );

    expect(store.objects.has(`avatars/${oldRef}`)).toBe(false);
    expect(store.objects.has(`avatars/${newRef}`)).toBe(true);
  });

  it("一度の掃除では削除数を抑え、残りは次へ回す", async () => {
    const orphanRefs = Array.from(
      { length: 27 },
      (_, index) => `local/00000000-0000-4000-8000-${String(index).padStart(12, "0")}.png`,
    );
    for (const ref of orphanRefs) {
      store.objects.set(`avatars/${ref}`, {
        bytes: png,
        type: "image/png",
        uploaded: new Date(Date.now() - 25 * 60 * 60 * 1000),
      });
    }

    const response = await upload("new", new Blob([png], { type: "image/png" }));
    expect(response.status).toBe(200);
    expect(orphanRefs.filter((ref) => store.objects.has(`avatars/${ref}`))).toHaveLength(2);
  });

  it("版が参照している顔は、現行の顔へ差し替わっても消さない", async () => {
    const first = await upload(mine, new Blob([png], { type: "image/png" }));
    const { avatarRef: versionedRef } = (await first.json()) as { avatarRef: string };
    const versionId = `av-version-${suffix}`;
    await local.d1
      .prepare(
        "INSERT INTO character_version (id, character_id, owner_user_id, version, schema_version, content_json, content_hash, created_at) VALUES (?, ?, 'local', 900, 1, ?, ?, 1)",
      )
      .bind(versionId, mine, JSON.stringify({ avatarRef: versionedRef }), `hash-${suffix}`)
      .run();
    try {
      const second = await upload(mine, new Blob([png], { type: "image/png" }));
      expect(second.status).toBe(200);
      expect(store.objects.has(`avatars/${versionedRef}`)).toBe(true);
    } finally {
      await local.d1.prepare("DELETE FROM character_version WHERE id = ?").bind(versionId).run();
    }
  });

  const characterSave = (content: Record<string, unknown>) =>
    handleCharactersRequest(
      new Request("https://example.test/api/characters", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(content),
      }),
    );
  const saveContent = (avatarRef: string | null) => ({
    name: "掃除検査キャラ",
    personality: "落ち着いた人柄",
    speechStyle: "短く話す",
    greeting: "こんにちは。",
    avatarRef,
  });

  it("掃除済みの顔を指す新規保存は409で断り、壊れた参照を残さない", async () => {
    const uploaded = await upload("new", new Blob([png], { type: "image/png" }));
    const { avatarRef } = (await uploaded.json()) as { avatarRef: string };
    store.objects.delete(`avatars/${avatarRef}`);

    const response = await characterSave(saveContent(avatarRef));
    expect(response.status).toBe(409);
    expect(await message(response)).toContain("画像を選び直してください");
    const row = await local.d1
      .prepare("SELECT id FROM character WHERE avatar = ?")
      .bind(avatarRef)
      .first();
    expect(row).toBeNull();
  });

  it("残っている顔は新規保存でき、保存後の掃除でも消えない", async () => {
    const uploaded = await upload("new", new Blob([png], { type: "image/png" }));
    const { avatarRef } = (await uploaded.json()) as { avatarRef: string };
    const response = await characterSave(saveContent(avatarRef));
    expect(response.status).toBe(201);
    const saved = (await response.json()) as { id: string };
    await flushWaitUntil();

    expect(store.objects.has(`avatars/${avatarRef}`)).toBe(true);
    const row = await local.d1
      .prepare("SELECT avatar FROM character WHERE id = ?")
      .bind(saved.id)
      .first<{ avatar: string }>();
    expect(row?.avatar).toBe(avatarRef);
    await local.d1
      .prepare("UPDATE character SET current_version_id = NULL WHERE id = ?")
      .bind(saved.id)
      .run();
    await local.d1
      .prepare("DELETE FROM character_revision WHERE character_id = ?")
      .bind(saved.id)
      .run();
    await local.d1
      .prepare("DELETE FROM character_version WHERE character_id = ?")
      .bind(saved.id)
      .run();
    await local.d1.prepare("DELETE FROM character WHERE id = ?").bind(saved.id).run();
  });

  it("画像でない名乗りのファイルは理由つきで断る", async () => {
    const response = await upload(mine, new Blob(["<html>"], { type: "text/html" }), "a.html");
    expect(response.status).toBe(415);
    expect(await message(response)).toContain("画像ではないファイル");
  });

  it("画像と名乗る偽物（中身が画像でない）も断る", async () => {
    const response = await upload(
      mine,
      new Blob(["<html>hello world</html>"], { type: "image/png" }),
    );
    expect(response.status).toBe(415);
    expect(await message(response)).toContain("画像ではないファイル");
  });

  it("大きすぎる画像は理由つきで断り、置かない", async () => {
    const before = store.objects.size;
    const big = new Uint8Array(AVATAR_MAX_BYTES + 1);
    big.set(png);
    const response = await upload(mine, new Blob([big], { type: "image/png" }));
    expect(response.status).toBe(413);
    expect(await message(response)).toContain("大きすぎ");
    expect(store.objects.size).toBe(before);
  });

  it("ファイルが無い・空は理由つきで断る", async () => {
    expect((await upload(mine, null)).status).toBe(400);
    const empty = await upload(mine, new Blob([], { type: "image/png" }));
    expect(empty.status).toBe(400);
    expect(await message(empty)).toContain("空");
  });

  it("他人の公開キャラへはアップロードできず、保存前の参照も配らない", async () => {
    await local.db.insert(characterTable).values({
      id: `av-foreign-${suffix}`,
      userId: stranger,
      name: "他人",
      systemPrompt: "設定",
      greeting: "こんにちは",
      tags: [],
      avatar: null,
      createdAt: Date.now(),
    });
    await local.d1
      .prepare(
        "INSERT INTO v2_character_publish (character_id, user_id, published_at, created_at) VALUES (?, ?, 1, 1)",
      )
      .bind(`av-foreign-${suffix}`, stranger)
      .run();
    try {
      const response = await upload(`av-foreign-${suffix}`, new Blob([png], { type: "image/png" }));
      expect(response.status).toBe(404);

      const own = await upload("new", new Blob([png], { type: "image/png" }));
      const { avatarRef } = (await own.json()) as { avatarRef: string };
      const unsaved = await serveUnsaved(`av-foreign-${suffix}`, avatarRef);
      expect(unsaved.status).toBe(404);
      expect(await unsaved.json()).toEqual({ code: "character_not_found" });
    } finally {
      await local.d1
        .prepare("DELETE FROM v2_character_publish WHERE character_id = ?")
        .bind(`av-foreign-${suffix}`)
        .run();
      await local.d1
        .prepare("DELETE FROM character WHERE id = ?")
        .bind(`av-foreign-${suffix}`)
        .run();
    }
  });

  it("保存前の参照は取り込み口が発行した形だけに限り、実体が無ければ missing", async () => {
    const bad = await serveUnsaved("new", "images/not-an-upload.png");
    expect(bad.status).toBe(400);
    expect(await bad.json()).toEqual({ code: "avatar_bad_ref" });

    const missing = await serveUnsaved("new", `local/${crypto.randomUUID()}.png`);
    expect(missing.status).toBe(404);
    expect(await missing.json()).toEqual({ code: "avatar_missing" });
  });

  it("この子との会話の画像を選ぶと顔として配信される", async () => {
    const response = await choose(mine, msgMine);
    expect(response.status).toBe(200);
    const { avatarRef } = (await response.json()) as { avatarRef: string };
    // 元の画像を消しても顔は残る（参照ではなくコピー）。
    store.objects.delete(`images/${msgMine}.png`);
    const served = await serveSaved(mine, avatarRef);
    expect(served.status).toBe(200);
    expect(new Uint8Array(await served.arrayBuffer())).toEqual(png);
    store.objects.set(`images/${msgMine}.png`, {
      bytes: png,
      type: "image/png",
      uploaded: new Date(),
    });
  });

  it("別のキャラの会話・他人の会話・消した画像・存在しない id は同じ理由で断る", async () => {
    for (const id of [msgOtherChar, msgStranger, msgGone, "no-such-message"]) {
      const response = await choose(mine, id);
      expect(response.status).toBe(404);
      expect(await message(response)).toContain("この子との会話の画像ではありません");
    }
  });

  it("動画・id 欠落・存在しないキャラは断る", async () => {
    const video = await choose(mine, msgVideo);
    expect(video.status).toBe(415);
    expect(await message(video)).toContain("動画");
    expect((await choose(mine, 42)).status).toBe(400);
    expect((await choose("no-such-character", msgMine)).status).toBe(404);
  });

  it("別オリジンからの取り込みは断り、置かない", async () => {
    const before = store.objects.size;
    const form = new FormData();
    form.set("file", new Blob([png], { type: "image/png" }), "a.png");
    const crossOrigin: Record<string, string>[] = [
      { "sec-fetch-site": "cross-site" },
      { origin: "https://evil.example" },
    ];
    for (const headers of crossOrigin) {
      const response = await handleAvatarPost(
        mine,
        new Request("https://example.test/x", { method: "POST", headers, body: form }),
      );
      expect(response.status).toBe(403);
    }
    const json = await handleAvatarPost(
      mine,
      new Request("https://example.test/x", {
        method: "POST",
        headers: { "content-type": "application/json", "sec-fetch-site": "cross-site" },
        body: JSON.stringify({ messageId: msgMine }),
      }),
    );
    expect(json.status).toBe(403);
    expect(store.objects.size).toBe(before);
  });

  it("JSON と名乗らない本文（単純リクエスト）は読まずに断る", async () => {
    const response = await handleAvatarPost(
      mine,
      new Request("https://example.test/x", {
        method: "POST",
        headers: { "content-type": "text/plain" },
        body: JSON.stringify({ messageId: msgMine }),
      }),
    );
    expect(response.status).toBe(415);
    const bare = await handleAvatarPost(
      mine,
      new Request("https://example.test/x", {
        method: "POST",
        body: JSON.stringify({ messageId: msgMine }),
      }),
    );
    expect(bare.status).toBe(415);
  });

  it("予約の new 以外の存在しないキャラ id へはアップロードできず、置かない", async () => {
    const before = store.objects.size;
    const response = await upload("zzz-does-not-exist", new Blob([png], { type: "image/png" }));
    expect(response.status).toBe(404);
    expect(store.objects.size).toBe(before);
  });

  it("顔の候補はこの子の画像だけで、全体の件数上限に左右されない", async () => {
    const env = platform.env as unknown as Parameters<typeof listAvatarCandidateIds>[0];
    const ids = (await listAvatarCandidateIds(env, mine)).map((item) => item.messageId);
    expect(ids).toContain(msgMine);
    for (const excluded of [msgOtherChar, msgStranger, msgGone, msgVideo]) {
      expect(ids).not.toContain(excluded);
    }
    expect(await listAvatarCandidateIds(env, "no-such-character")).toEqual([]);
  });
});
