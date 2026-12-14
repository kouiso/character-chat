// #354: アカウント単位の削除。ユーザーのキャラを全部カスケードで消し、
// 設定・グループ・購読などユーザーに直接紐づく行も消す。取り消せない操作なので
// 入口の画面で確認を挟む（server 側は来た要求をそのまま実行するだけ）。
import { createDb, deleteAccountCascade, describeError } from "@v2/db";

import { crossOriginError, crossSiteError } from "./cross-origin";
import { deleteExternalCopies, ExternalDeleteError } from "./external-delete";
import { reportFailure } from "./log";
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
  let result: Awaited<ReturnType<typeof deleteAccountCascade>>;
  try {
    result = await deleteAccountCascade(env.DB, ownerIds, async (payload) => {
      await deleteExternalCopies(env, payload);
    });
  } catch (error) {
    if (error instanceof ExternalDeleteError) {
      reportFailure(env, {
        event: "account_delete_external_failed",
        level: "error",
        reason: describeError(error),
      });
      return privateJson(
        { message: "アカウントを削除できませんでした。もう一度試してください。" },
        503,
      );
    }
    throw error;
  }
  return privateJson({ deleted: true, r2Keys: result.r2Keys.length, r2Failures: 0 });
};
