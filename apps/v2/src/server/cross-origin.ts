// 同一出所だけを許す検査。mutate する経路（character・account）で同じ判定を
// 使うためにここへ置く。2 か所に写すと片方だけ直した時にずれる。
const message = (status: number, text: string): Response =>
  Response.json(
    { message: text },
    {
      status,
      headers: {
        "cache-control": "private, no-store",
        pragma: "no-cache",
        vary: "Authorization",
      },
    },
  );

export const crossOriginError = (request: Request): Response | null => {
  const origin = request.headers.get("origin");
  if (!origin) return null;
  try {
    if (new URL(origin).origin !== origin || origin !== new URL(request.url).origin) {
      return message(403, "リクエストを確認してください。");
    }
  } catch {
    return message(403, "リクエストを確認してください。");
  }
  return null;
};

export const crossSiteError = (request: Request): Response | null =>
  request.headers.get("sec-fetch-site")?.toLowerCase() === "cross-site"
    ? message(403, "リクエストを確認してください。")
    : null;
