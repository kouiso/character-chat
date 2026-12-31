// #309: グループの削除。グループの中身（発言・記憶・参加）は D1 にしか無いので batch 1 回で消す。
import { z } from "zod";

import { crossOriginError, crossSiteError } from "./cross-origin";
import { LOCAL_USER_ID } from "./identity";
import { getPlatform } from "./platform";

const idSchema = z.string().min(1).max(120);

// 1 組ぶんの削除。持ち主が違えば何も消さない。履歴の全消しも同じ道を通す
export const deleteOwnedGroup = async (db: D1Database, groupId: string): Promise<boolean> => {
  const owned = await db
    .prepare("SELECT id FROM v2_group WHERE id = ? AND user_id = ?")
    .bind(groupId, LOCAL_USER_ID)
    .first();
  if (!owned) return false;
  await db.batch(
    [
      "DELETE FROM v2_group_message WHERE group_id = ?",
      "DELETE FROM v2_group_memory WHERE group_id = ?",
      "DELETE FROM v2_group_member WHERE group_id = ?",
      "DELETE FROM v2_group WHERE id = ?",
    ].map((sql) => db.prepare(sql).bind(groupId)),
  );
  return true;
};

export const handleGroupDeleteRequest = async (
  groupId: string,
  request: Request,
): Promise<Response> => {
  const requestError = crossOriginError(request) ?? crossSiteError(request);
  if (requestError) return requestError;
  const id = idSchema.safeParse(groupId);
  if (!id.success) return Response.json({ message: "グループIDが不正です。" }, { status: 400 });

  const { env } = await getPlatform();
  if (!(await deleteOwnedGroup(env.DB, id.data))) {
    return Response.json({ message: "グループが見つかりません。" }, { status: 404 });
  }
  return Response.json({ deleted: true });
};
