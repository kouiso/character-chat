// #354: アカウント単位の削除。ユーザーのキャラを全部カスケードで消し、
// 設定・グループ・購読などユーザーに直接紐づく行も消す。取り消せない操作なので
// 入口の画面で確認を挟む（server 側は来た要求をそのまま実行するだけ）。
import { createDb, deleteAccountCascade } from "@v2/db";

import { crossOriginError, crossSiteError } from "./cross-origin";
import { listOwnerIds } from "./identity";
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
  const originError = crossOriginError(request);
  if (originError) return originError;
  const siteError = crossSiteError(request);
  if (siteError) return siteError;

  const { env } = await getPlatform();
  // 旧名義のキャラも本人の物としてマイ画面に並ぶ以上、名義の全部を消さないと
  // 「アカウント削除後に再ログインしても残らない」を満たさない
  const ownerIds = await listOwnerIds(createDb(env.DB));
  const result = await deleteAccountCascade(env.DB, ownerIds);
  let r2Failures = 0;
  const bucket = env.BUCKET as R2Bucket | undefined;
  if (result.r2Keys.length > 0) {
    if (!bucket) {
      // 束縛が外れているのに成功と同じ応答を返すと、消えていない実体が残ったまま
      // 利用者には全部消えたように見える。消せなかった数として正直に数える
      r2Failures = result.r2Keys.length;
    } else {
      const settled = await Promise.allSettled(result.r2Keys.map((key) => bucket.delete(key)));
      r2Failures = settled.filter((item) => item.status === "rejected").length;
    }
  }
  return privateJson({ deleted: true, r2Keys: result.r2Keys.length, r2Failures });
};
