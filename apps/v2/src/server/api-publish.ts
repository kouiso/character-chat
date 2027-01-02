// キャラ公開 API（RIT-206）。公開状態は v2_character_publish（character は v1 共有表のため別表）。
// GET=公開状態、PUT=公開（summary 任意）、DELETE=非公開。公開は本人のキャラのみ。
import {
  characterContentSchema,
  createCharacterWithVersion,
  createDb,
  ensureLocalUser,
  legacyCharacterContent,
  storedCharacterContentSchema,
  type CharacterContent,
} from "@v2/db";
import { z } from "zod";

import { canAccessCharacter } from "./character-access";
import { parseCatalogQuery, parseTags, queryCatalogItems } from "./catalog-query";
import { LOCAL_USER_ID } from "./identity";
import { MinorContentError, minorSaveMessage, rejectMinorInput } from "./minor-guard";
import { getPlatform } from "./platform";

const json = (status: number, body: Record<string, unknown>): Response =>
  Response.json(body, { status });

const publishBodySchema = z.object({
  summary: z.string().max(500).optional(),
});

// 本人所有確認（生 D1：apps/v2 の drizzle 二重版ルール）
const ownsCharacter = canAccessCharacter;

const publishedRow = async (db: D1Database, characterId: string) =>
  db
    .prepare(
      "SELECT character_id, user_id, summary, published_at FROM v2_character_publish WHERE character_id = ?",
    )
    .bind(characterId)
    .first<{
      character_id: string;
      user_id: string;
      summary: string | null;
      published_at: number;
    }>();

export type CatalogItem = {
  characterId: string;
  name: string;
  avatar: string | null;
  greeting: string;
  tags: string[];
  summary: string | null;
  authorUserId: string;
  publishedAt: number;
  // そのキャラのクリップの総再生数（RIT-30 ギャップのプレイ数表示）。
  playCount: number;
};

const toCatalogItem = (row: {
  character_id: string;
  user_id: string;
  summary: string | null;
  published_at: number;
  name: string;
  avatar: string | null;
  greeting: string;
  tags?: string | null;
  play_count: number | null;
}): CatalogItem => ({
  characterId: row.character_id,
  name: row.name,
  avatar: row.avatar,
  greeting: row.greeting,
  tags: parseTags(row.tags ?? null),
  summary: row.summary,
  authorUserId: row.user_id,
  publishedAt: row.published_at,
  playCount: row.play_count ?? 0,
});

// GET /api/characters/:id/publish — 自分のキャラの公開状態
export const handlePublishStatus = async (characterId: string): Promise<Response> => {
  const { env } = await getPlatform();
  if (!(await ownsCharacter(env.DB, characterId)))
    return json(404, { message: "キャラクターが見つかりません。" });
  const row = await publishedRow(env.DB, characterId);
  return json(200, { published: row !== null, summary: row?.summary ?? null });
};

// PUT /api/characters/:id/publish {summary?} — 公開（冪等 upsert）
export const handlePublishSet = async (
  characterId: string,
  request: Request,
): Promise<Response> => {
  const body = publishBodySchema.safeParse(await request.json().catch(() => ({})));
  if (!body.success) return json(422, { message: "summary は500字以内で指定してください。" });
  const { env } = await getPlatform();
  if (!(await ownsCharacter(env.DB, characterId)))
    return json(404, { message: "キャラクターが見つかりません。" });
  // 確認を入れる前に保存したキャラが一覧へ出ないように、公開する時にも中身を見る
  const character = await env.DB.prepare(
    "SELECT name, system_prompt, greeting, tags FROM character WHERE id = ?",
  )
    .bind(characterId)
    .first<{ name: string; system_prompt: string; greeting: string; tags: string | null }>();
  const minor = rejectMinorInput(
    [
      body.data.summary,
      character?.name,
      character?.system_prompt,
      character?.greeting,
      ...parseTags(character?.tags ?? null),
    ],
    minorSaveMessage,
  );
  if (minor) return minor;
  const now = Date.now();
  await env.DB.prepare(
    "INSERT INTO v2_character_publish (character_id, user_id, summary, published_at, created_at) " +
      "VALUES (?, ?, ?, ?, ?) ON CONFLICT(character_id) DO UPDATE SET summary = excluded.summary",
  )
    .bind(characterId, LOCAL_USER_ID, body.data.summary ?? null, now, now)
    .run();
  return json(200, { published: true });
};

// DELETE /api/characters/:id/publish — 非公開に戻す
export const handlePublishUnset = async (characterId: string): Promise<Response> => {
  const { env } = await getPlatform();
  if (!(await ownsCharacter(env.DB, characterId)))
    return json(404, { message: "キャラクターが見つかりません。" });
  await env.DB.prepare("DELETE FROM v2_character_publish WHERE character_id = ?")
    .bind(characterId)
    .run();
  return json(200, { published: false });
};

// /catalog ページの server fn からも同じ一覧を引くためクエリを共有する
export const loadCatalogItems = async (db: D1Database): Promise<CatalogItem[]> => {
  const { results } = await db
    .prepare(
      "SELECT p.character_id, p.user_id, p.summary, p.published_at, c.name, c.avatar, c.greeting, c.tags, " +
        "(SELECT COALESCE(SUM(play_count), 0) FROM v2_clip WHERE v2_clip.character_id = p.character_id) " +
        "AS play_count " +
        "FROM v2_character_publish p JOIN character c ON c.id = p.character_id " +
        "ORDER BY p.published_at DESC LIMIT 500",
    )
    .all<{
      character_id: string;
      user_id: string;
      summary: string | null;
      published_at: number;
      name: string;
      avatar: string | null;
      greeting: string;
      tags: string | null;
      play_count: number | null;
    }>();
  return (results ?? []).map(toCatalogItem);
};

// tags が JSON 文字列で SQL では絞れないため、絞り込みと並べ替えは取得後に行う（上限500件）。
export const handleCatalogList = async (request?: Request): Promise<Response> => {
  const query = parseCatalogQuery(
    request ? new URL(request.url).searchParams : new URLSearchParams(),
  );
  if (!query.ok) return json(422, { message: query.message });
  const { env } = await getPlatform();
  return json(200, { items: queryCatalogItems(await loadCatalogItems(env.DB), query.value) });
};

// GET /api/catalog/:id — 公開キャラ詳細（公開中のみ。プロンプト等は返さない）
export const handleCatalogDetail = async (characterId: string): Promise<Response> => {
  const { env } = await getPlatform();
  const row = await env.DB.prepare(
    "SELECT p.character_id, p.user_id, p.summary, p.published_at, c.name, c.avatar, c.greeting, c.tags, " +
      "(SELECT COALESCE(SUM(play_count), 0) FROM v2_clip WHERE v2_clip.character_id = p.character_id) " +
      "AS play_count " +
      "FROM v2_character_publish p JOIN character c ON c.id = p.character_id " +
      "WHERE p.character_id = ?",
  )
    .bind(characterId)
    .first<{
      character_id: string;
      user_id: string;
      summary: string | null;
      published_at: number;
      name: string;
      avatar: string | null;
      greeting: string;
      tags: string | null;
      play_count: number | null;
    }>();
  if (!row) return json(404, { message: "公開キャラクターが見つかりません。" });
  return json(200, toCatalogItem(row));
};

// 前の版に戻すと番号の大きい版はいまの版でなくなるので、指している版を読む
const currentContentJson = async (db: D1Database, characterId: string): Promise<string | null> => {
  const version = await db
    .prepare(
      "SELECT content_json FROM character_version WHERE character_id = ? AND id = " +
        "(SELECT current_version_id FROM character WHERE character.id = character_version.character_id)",
    )
    .bind(characterId)
    .first<{ content_json: string }>();
  return version?.content_json ?? null;
};

const parseContent = (
  json: string,
  schema: typeof characterContentSchema | typeof storedCharacterContentSchema,
): CharacterContent | null => {
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    return null;
  }
  const content = schema.safeParse(raw);
  return content.success ? content.data : null;
};

// 公式の子は公開の行も版も無いことがあるので、その時は character の行から組み立てる
const officialContent = async (
  db: D1Database,
  characterId: string,
): Promise<CharacterContent | null | "missing"> => {
  const row = await db
    .prepare(
      "SELECT name, system_prompt, greeting, tags, avatar FROM character WHERE id = ? AND is_official = 1",
    )
    .bind(characterId)
    .first<{
      name: string;
      system_prompt: string;
      greeting: string;
      tags: string | null;
      avatar: string | null;
    }>();
  if (!row) return "missing";
  const version = await currentContentJson(db, characterId);
  // 移してきた長い設定をそのまま持てるよう、入力の上限は当てない
  if (version) return parseContent(version, storedCharacterContentSchema);
  return legacyCharacterContent({
    name: row.name,
    systemPrompt: row.system_prompt,
    greeting: row.greeting,
    tags: parseTags(row.tags),
    avatar: row.avatar,
  });
};

const publishedContent = async (
  db: D1Database,
  characterId: string,
): Promise<CharacterContent | null | "missing"> => {
  if (!(await publishedRow(db, characterId))) return "missing";
  const version = await currentContentJson(db, characterId);
  return version ? parseContent(version, characterContentSchema) : "missing";
};

// 絵の見た目は版でなく character の欄にあり、写さないと画像を作れない。
// 持ち主の指定が無いと公開した子の LoRA まで渡るので、公式の子に限る
const copyVisual = async (db: D1Database, from: string, to: string): Promise<void> => {
  await db
    .prepare(
      "UPDATE character SET (visual_prompt, image_meta, lora_model, lora_weight, lora_trigger_prompt) = " +
        "(SELECT visual_prompt, image_meta, lora_model, lora_weight, lora_trigger_prompt " +
        "FROM character WHERE id = ?) WHERE id = ?",
    )
    .bind(from, to)
    .run();
};

// POST /api/catalog/:id/fork — 公開キャラ・公式の子を自分のライブラリへ複製。
// 台帳・記憶・会話は持ち越さない（createCharacterWithVersion で新規作成するだけ）。
export const handleCatalogFork = async (characterId: string): Promise<Response> => {
  const { env } = await getPlatform();
  const official = await officialContent(env.DB, characterId);
  const content = official === "missing" ? await publishedContent(env.DB, characterId) : official;
  if (content === "missing") return json(404, { message: "公開キャラクターが見つかりません。" });
  if (!content) return json(503, { message: "公開内容を読み込めませんでした。" });
  const db = createDb(env.DB);
  await ensureLocalUser(db);
  try {
    const created = await createCharacterWithVersion(db, LOCAL_USER_ID, content);
    if (official !== "missing") await copyVisual(env.DB, characterId, created.id);
    return json(201, created);
  } catch (error) {
    if (!(error instanceof MinorContentError)) throw error;
    return json(422, { message: minorSaveMessage(error) });
  }
};
