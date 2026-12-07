import { createDb } from "@v2/db";

import { listOwnerIds, LOCAL_USER_ID } from "./identity";

// 取り込み口が発行した参照だけを掃除対象にする。手で置いた同じ prefix の実体まで
// 消すと、掃除が利用者のデータ破棄へ変わる。
const UPLOADED_AVATAR_REF = new RegExp(
  `^${LOCAL_USER_ID}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\\.(?:png|jpg|webp|gif)$`,
);
export const isUploadedAvatarRef = (ref: string): boolean => UPLOADED_AVATAR_REF.test(ref);

type CleanupEnv = { DB: D1Database; BUCKET: R2Bucket };

// 保存前の参照は開いている別の編集画面からは見えない。取り込み直後まで消すと
// 並行して開いた下書きの顔を奪うので、一日だけは猶予を置く。
const AVATAR_ORPHAN_GRACE_MS = 24 * 60 * 60 * 1000;

const ownerMarks = (owners: readonly string[]): string => owners.map(() => "?").join(", ");

const referencedAvatarRefs = async (env: CleanupEnv): Promise<Set<string>> => {
  const owners = await listOwnerIds(createDb(env.DB));
  const marks = ownerMarks(owners);
  const current = await env.DB.prepare(
    `SELECT avatar FROM character WHERE user_id IN (${marks}) AND avatar IS NOT NULL`,
  )
    .bind(...owners)
    .all<{ avatar: string | null }>();
  const versions = await env.DB.prepare(
    `SELECT json_extract(content_json, '$.avatarRef') AS avatarRef
     FROM character_version WHERE owner_user_id IN (${marks})`,
  )
    .bind(...owners)
    .all<{ avatarRef: string | null }>();
  return new Set(
    [...(current.results ?? []), ...(versions.results ?? [])].flatMap((row) => {
      const value = "avatar" in row ? row.avatar : row.avatarRef;
      return typeof value === "string" && value.length > 0 ? [value] : [];
    }),
  );
};

// 顔の実体は版の contentJson からも参照される。現行だけを見て消すと、
// 版の画面と復元で同じ顔を返す約束を壊すため、現行と全版の両方を生きた参照として残す。
const deleteIfOrphaned = async (
  bucket: R2Bucket,
  object: R2Object,
  referenced: ReadonlySet<string>,
): Promise<void> => {
  const ref = object.key.slice("avatars/".length);
  if (!isUploadedAvatarRef(ref) || referenced.has(ref)) return;
  if (
    object.uploaded instanceof Date &&
    Date.now() - object.uploaded.getTime() < AVATAR_ORPHAN_GRACE_MS
  ) {
    return;
  }
  try {
    await bucket.delete(object.key);
  } catch {
    // 1件の削除失敗で残りの掃除と本来の保存処理を止めない。
  }
};

const deleteListedOrphans = async (
  env: CleanupEnv,
  referenced: ReadonlySet<string>,
): Promise<void> => {
  let cursor: string | undefined;
  do {
    const listed = await env.BUCKET.list({
      prefix: `avatars/${LOCAL_USER_ID}/`,
      cursor,
      limit: 1000,
    });
    await Promise.all(
      listed.objects.map((object) => deleteIfOrphaned(env.BUCKET, object, referenced)),
    );
    cursor = listed.truncated ? listed.cursor : undefined;
  } while (cursor);
};

export const cleanupUnreferencedAvatarObjects = async (
  env: CleanupEnv,
  keepRefs: readonly string[] = [],
): Promise<void> => {
  try {
    const referenced = await referencedAvatarRefs(env);
    for (const ref of keepRefs) referenced.add(ref);
    await deleteListedOrphans(env, referenced);
  } catch {
    // 掃除は保存や取り込みの成功条件ではない。次の保存時にまた拾う。
  }
};
