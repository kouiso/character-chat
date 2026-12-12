// #354: アカウント単位の削除。ユーザーのキャラを全部カスケードで消し、
// 設定・グループ・購読などユーザーに直接紐づく行も消す。取り消せない操作なので
// 入口の画面で確認を挟む（server 側は来た要求をそのまま実行するだけ）。
import { createDb, deleteAccountCascade } from "@v2/db";

import { LOCAL_USER_ID } from "./identity";
import { getPlatform } from "./platform";

const privateJson = (body: unknown, status = 200): Response =>
  Response.json(body, {
    status,
    headers: {
      "cache-control": "private, no-store",
      pragma: "no-cache",
      vary: "Authorization",
    },
  });

export const handleAccountDeleteRequest = async (request: Request): Promise<Response> => {
  if (request.method !== "DELETE")
    return privateJson({ message: "この操作には対応していません。" }, 405);
  const origin = request.headers.get("origin");
  if (origin) {
    try {
      if (origin !== new URL(request.url).origin)
        return privateJson({ message: "リクエストを確認してください。" }, 403);
    } catch {
      return privateJson({ message: "リクエストを確認してください。" }, 403);
    }
  }
  if (request.headers.get("sec-fetch-site")?.toLowerCase() === "cross-site") {
    return privateJson({ message: "リクエストを確認してください。" }, 403);
  }

  const { env } = await getPlatform();
  const database = createDb(env.DB);
  const result = await deleteAccountCascade(database, LOCAL_USER_ID);
  let r2Failures = 0;
  const bucket = (env as { BUCKET?: { delete(key: string): Promise<void> } }).BUCKET;
  if (bucket && result.r2Keys.length > 0) {
    const settled = await Promise.allSettled(result.r2Keys.map((key) => bucket.delete(key)));
    r2Failures = settled.filter((item) => item.status === "rejected").length;
  }
  return privateJson({ deleted: true, r2Keys: result.r2Keys.length, r2Failures });
};
