// 認証を通った応答が共有キャッシュへ載らんよう、全応答を私用扱いへ倒す。
const privateHeaders = {
  "cache-control": "private, no-store",
  pragma: "no-cache",
};

export const preventSharedCaching = (response: Response): Response => {
  const secured = new Response(response.body, response);
  const declared = secured.headers.get("cache-control");
  if (declared) {
    // ASSETS やハンドラが宣言した方針（immutable・no-cache 等）は潰さず、
    // 共有キャッシュへ載る余地だけ消す。no-cache は保存を禁じんので private を必ず足す。
    const withoutPublic = declared.replace(/\bpublic\b/i, "private");
    secured.headers.set(
      "cache-control",
      /\b(private|no-store)\b/i.test(withoutPublic) ? withoutPublic : `private, ${withoutPublic}`,
    );
  } else {
    secured.headers.set("cache-control", privateHeaders["cache-control"]);
    secured.headers.set("pragma", privateHeaders.pragma);
  }
  const vary = secured.headers.get("vary");
  secured.headers.set("vary", vary ? `${vary}, Authorization` : "Authorization");
  return secured;
};
