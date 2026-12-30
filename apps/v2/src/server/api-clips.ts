// クリップ API（RIT-30 ギャップ）。POST /api/clips で生成登録、GET /api/clips/:id で
// ポーリング、POST /api/clips/:id/play で再生数を加算。一覧・素材画像の読み出しは
// ページの server fn からも同じ関数を引く。
import { z } from "zod";

import { ImageGenerationError } from "./image-generation";
import { LOCAL_USER_ID } from "./identity";
import { MinorContentError, minorGenerationMessage } from "./minor-guard";
import { getPlatform } from "./platform";
import {
  ClipGenerationFailedError,
  ClipSourceMissingError,
  pollClipGeneration,
  startClipGeneration,
} from "./clip-generation";
import { readInstruction, type StoredInstruction } from "./clip-instruction";
import { crossOriginError, crossSiteError } from "./cross-origin";

const json = (status: number, body: Record<string, unknown>): Response =>
  Response.json(body, { status });

export const clipErrorResponse = (error: unknown): Response => {
  if (error instanceof ClipSourceMissingError) {
    return json(error.status, { message: error.message, code: "source_missing" });
  }
  if (error instanceof ClipGenerationFailedError) {
    return json(error.status, { message: error.message, clipId: error.clipId });
  }
  if (error instanceof MinorContentError) {
    return json(422, { message: minorGenerationMessage(error) });
  }
  if (error instanceof ImageGenerationError) {
    return json(error.status, { message: error.message });
  }
  throw error;
};

export type ClipListItem = {
  id: string;
  characterId: string;
  characterName: string;
  characterDeleted: boolean;
  status: string;
  // 利用者が入れた動きの指定。無ければ ""
  instruction: string;
  playCount: number;
  videoUrl?: string;
  posterUrl?: string;
  createdAt: number;
};

type ClipListRow = Omit<
  ClipListItem,
  "videoUrl" | "posterUrl" | "characterDeleted" | "instruction"
> &
  StoredInstruction & {
    characterDeleted: number;
    videoKey: string | null;
    sourceMessageId: string | null;
  };

// 一覧は新しい順。自分のクリップだけ（個人利用なので user_id=local 固定）。
// 止めた行と、知らせを閉じた行は出さない。
export const listClipRows = async (db: D1Database, userId: string): Promise<ClipListItem[]> => {
  const { results } = await db
    .prepare(
      "SELECT cl.id, cl.character_id AS characterId, COALESCE(c.name, '削除された子') AS characterName, " +
        "c.id IS NULL AS characterDeleted, cl.status, cl.prompt, cl.instruction, " +
        "cl.play_count AS playCount, cl.video_key AS videoKey, cl.created_at AS createdAt, " +
        "ig.message_id AS sourceMessageId, ig.prompt AS sourcePrompt " +
        "FROM v2_clip cl LEFT JOIN character c ON c.id = cl.character_id " +
        "LEFT JOIN v2_image_generation ig ON ig.id = cl.source_generation_id " +
        "WHERE cl.user_id = ? AND cl.canceled_at IS NULL AND cl.dismissed_at IS NULL " +
        "ORDER BY cl.created_at DESC LIMIT 100",
    )
    .bind(userId)
    .all<ClipListRow>();
  return (results ?? []).map((row) => ({
    id: row.id,
    characterId: row.characterId,
    characterName: row.characterName,
    characterDeleted: row.characterDeleted === 1,
    status: row.status,
    instruction: readInstruction(row),
    playCount: row.playCount,
    createdAt: row.createdAt,
    videoUrl:
      row.status === "ok" && row.videoKey
        ? `/api/clip-media/${encodeURIComponent(row.id)}`
        : undefined,
    // 削除された子は顔を出さない（WORDING）
    posterUrl:
      row.characterDeleted !== 1 && row.sourceMessageId
        ? `/api/media/${encodeURIComponent(row.sourceMessageId)}`
        : undefined,
  }));
};

export type ClippableImage = {
  imageGenerationId: string;
  messageId: string;
  imageUrl: string;
  createdAt: number;
};

// 創作センターの素材選択肢。first-frame にできるのは生成済み画像だけ。
// 表示 URL は message_id 経由の既存 /api/media で所有者確認つき配信に乗せる。
export const listClippableImages = async (
  db: D1Database,
  characterId: string,
): Promise<ClippableImage[]> => {
  const { results } = await db
    .prepare(
      "SELECT ig.id AS imageGenerationId, ig.message_id AS messageId, ig.created_at AS createdAt " +
        "FROM v2_image_generation ig " +
        "WHERE ig.character_id = ? AND ig.status = 'ok' AND ig.image_key IS NOT NULL " +
        "AND ig.message_id IS NOT NULL ORDER BY ig.created_at DESC LIMIT 24",
    )
    .bind(characterId)
    .all<Omit<ClippableImage, "imageUrl">>();
  return (results ?? []).map((row) => ({
    ...row,
    imageUrl: `/api/media/${encodeURIComponent(row.messageId)}`,
  }));
};

const startSchema = z.object({
  characterId: z.string().min(1).max(120),
  imageGenerationId: z.string().min(1).max(120),
  instruction: z.string().max(400).optional(),
});

// POST /api/clips — クリップ生成の登録。完了までは数分掛かるので id を返し GET でポーリング。
export const handleClipStartRequest = async (request: Request): Promise<Response> => {
  const requestError = crossOriginError(request) ?? crossSiteError(request);
  if (requestError) return requestError;
  const parsed = startSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return json(400, { message: "characterIdとimageGenerationIdを指定してください。" });
  }
  try {
    const { env } = await getPlatform();
    const result = await startClipGeneration({
      env,
      userId: LOCAL_USER_ID,
      characterId: parsed.data.characterId,
      imageGenerationId: parsed.data.imageGenerationId,
      instruction: parsed.data.instruction,
    });
    return json(200, result);
  } catch (error) {
    return clipErrorResponse(error);
  }
};

// GET /api/clips/:id — 生成状態。未終端なら上流を1回ポーリングする。
export const handleClipStatusRequest = async (clipId: string): Promise<Response> => {
  try {
    const { env } = await getPlatform();
    const result = await pollClipGeneration({ env, userId: LOCAL_USER_ID, clipId });
    return json(200, result);
  } catch (error) {
    return clipErrorResponse(error);
  }
};

// POST /api/clips/:id/play — 再生数を1足す。自分のクリップだけ加算可。
export const handleClipPlayRequest = async (
  clipId: string,
  request: Request,
): Promise<Response> => {
  const requestError = crossOriginError(request) ?? crossSiteError(request);
  if (requestError) return requestError;
  const { env } = await getPlatform();
  const updated = await env.DB.prepare(
    "UPDATE v2_clip SET play_count = play_count + 1 WHERE id = ? AND user_id = ? AND status = 'ok'",
  )
    .bind(clipId, LOCAL_USER_ID)
    .run();
  if (!updated.meta.changes) {
    return json(404, { message: "クリップが見つかりません。" });
  }
  const row = await env.DB.prepare("SELECT play_count AS playCount FROM v2_clip WHERE id = ?")
    .bind(clipId)
    .first<{ playCount: number }>();
  return json(200, { playCount: row?.playCount ?? 0 });
};

// GET /api/clip-media/:id — 動画配信。所有者確認つき（他人のクリップは 404）。
export const readClipVideoKey = async (db: D1Database, clipId: string): Promise<string | null> => {
  const row = await db
    .prepare("SELECT video_key AS videoKey FROM v2_clip WHERE id = ? AND user_id = ?")
    .bind(clipId, LOCAL_USER_ID)
    .first<{ videoKey: string | null }>();
  return row?.videoKey ?? null;
};

// ページ loader 用の server fn は ./clips へ分けてある（api-* は REST 専用。route
// コンポーネントがこれを import すると platform までクライアントバンドルへ混ざる）。
