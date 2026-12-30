import { assertAdultOnly, MinorContentError } from "@v2/db";

export { assertAdultOnly, MinorContentError } from "@v2/db";

export const MINOR_PROMPT_LINE = "登場人物は 18 歳未満を出さん。";
export const MINOR_NEGATIVE_TAGS = "child, underage";

const rejection = (error: MinorContentError, action: "保存" | "生成"): string =>
  `未成年を思わせる表現「${error.matched}」が含まれているため${action}できません`;

export const minorSaveMessage = (error: MinorContentError): string => rejection(error, "保存");
export const minorGenerationMessage = (error: MinorContentError): string =>
  rejection(error, "生成");

// 結果を値で返す生成の関数向け。他の例外はそのまま上へ返す。
export const minorBlocked = (error: unknown): { ok: false; status: 422; message: string } => {
  if (!(error instanceof MinorContentError)) throw error;
  return { ok: false, status: 422, message: minorGenerationMessage(error) };
};

// 入力を先に見る API 向け。通れば null、違反なら 422 の応答を返す。
export const rejectMinorInput = (
  texts: readonly (string | null | undefined)[],
  toMessage: (error: MinorContentError) => string,
): Response | null => {
  try {
    assertAdultOnly(texts);
    return null;
  } catch (error) {
    if (!(error instanceof MinorContentError)) throw error;
    return Response.json({ message: toMessage(error) }, { status: 422 });
  }
};
