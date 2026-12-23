// クリップの中止・削除・失敗の知らせを閉じる・つくり直し。どれも user_id で絞る。
import { describeError, logEvent } from "@v2/db";

import { readInstruction, type StoredInstruction } from "./clip-instruction";
import { startClipGeneration } from "./clip-generation";
import { ImageGenerationError } from "./image-generation";

import type { VideoEnv } from "./video-generation";

const notFound = () => new ImageGenerationError("クリップが見つかりません。", 404);

const readStatus = async (db: D1Database, userId: string, clipId: string): Promise<string> => {
  const row = await db
    .prepare(
      "SELECT CASE WHEN canceled_at IS NULL THEN status ELSE 'canceled' END AS status " +
        "FROM v2_clip WHERE id = ? AND user_id = ?",
    )
    .bind(clipId, userId)
    .first<{ status: string }>();
  if (!row) throw notFound();
  return row.status;
};

// 中止は行の印だけ。上流の生成は取り消せないので、できあがっても取り込まない。
// 先に出来上がっていた時は、その状態を返して画面に一覧を読み直させる。
export const cancelClip = async (
  db: D1Database,
  userId: string,
  clipId: string,
): Promise<{ status: string }> => {
  await db
    .prepare(
      "UPDATE v2_clip SET canceled_at = ? WHERE id = ? AND user_id = ? " +
        "AND status IN ('queued','processing') AND canceled_at IS NULL",
    )
    .bind(Date.now(), clipId, userId)
    .run();
  return { status: await readStatus(db, userId, clipId) };
};

export const deleteClip = async (env: VideoEnv, userId: string, clipId: string): Promise<void> => {
  const row = await env.DB.prepare(
    "DELETE FROM v2_clip WHERE id = ? AND user_id = ? RETURNING video_key AS videoKey",
  )
    .bind(clipId, userId)
    .first<{ videoKey: string | null }>();
  if (!row) throw notFound();
  if (!row.videoKey) return;
  // 行はもう消えている。ここで失敗を返すと「クリップは残っています」が嘘になる
  await env.BUCKET.delete(row.videoKey).catch((error: unknown) => {
    logEvent({
      event: "video_generation_error",
      level: "error",
      reason: describeError(error),
      generationId: clipId,
    });
  });
};

export const dismissClip = async (
  db: D1Database,
  userId: string,
  clipId: string,
): Promise<void> => {
  const updated = await db
    .prepare(
      "UPDATE v2_clip SET dismissed_at = ? WHERE id = ? AND user_id = ? " +
        "AND (status = 'failed' OR canceled_at IS NOT NULL)",
    )
    .bind(Date.now(), clipId, userId)
    .run();
  if (!updated.meta.changes) throw notFound();
};

type RetryRow = StoredInstruction & { characterId: string; sourceGenerationId: string | null };

export const retryClip = async (input: {
  env: VideoEnv;
  userId: string;
  clipId: string;
  fetchImpl?: typeof fetch;
}): Promise<{ clipId: string; status: string }> => {
  const { env, userId, clipId } = input;
  const row = await env.DB.prepare(
    "SELECT cl.character_id AS characterId, cl.source_generation_id AS sourceGenerationId, " +
      "cl.instruction, cl.prompt, ig.prompt AS sourcePrompt FROM v2_clip cl " +
      "LEFT JOIN v2_image_generation ig ON ig.id = cl.source_generation_id " +
      "WHERE cl.id = ? AND cl.user_id = ?",
  )
    .bind(clipId, userId)
    .first<RetryRow>();
  if (!row) throw notFound();
  // 二度押しで 2 本分の費用が掛からんよう、始める前に元の行を 1 回だけ取る
  const claimed = await env.DB.prepare(
    "UPDATE v2_clip SET dismissed_at = ? WHERE id = ? AND user_id = ? AND dismissed_at IS NULL " +
      "AND (status = 'failed' OR canceled_at IS NOT NULL)",
  )
    .bind(Date.now(), clipId, userId)
    .run();
  if (!claimed.meta.changes) {
    throw new ImageGenerationError("このクリップはつくり直せません。", 409);
  }
  try {
    return await startClipGeneration({
      env,
      userId,
      characterId: row.characterId,
      imageGenerationId: row.sourceGenerationId ?? "",
      instruction: readInstruction(row),
      fetchImpl: input.fetchImpl,
    });
  } catch (error) {
    // 502 は新しい失敗の行が残っている。それ以外は行が増えないので、元の知らせを戻す
    if (!(error instanceof ImageGenerationError && error.status === 502)) {
      await env.DB.prepare("UPDATE v2_clip SET dismissed_at = NULL WHERE id = ?")
        .bind(clipId)
        .run();
    }
    throw error;
  }
};
