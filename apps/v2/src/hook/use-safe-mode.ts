import { useEffect, useState } from "react";

// セーフモードの読み取り。保存は /api/settings（D1 が正本）。
// 画面に心の声の層が並ぶので、呼び出しごとに打たず済むよう結果をモジュールで分け合う。
// 試験で fetch を差し替えた時は読み直す（本番では変わらんので1回だけになる）。
// 読めん時は false のまま進める（読み取りの失敗で機能そのものが消える方が害）。
let shared: { fetchImpl: typeof fetch; promise: Promise<boolean> } | null = null;

const readSafeMode = (): Promise<boolean> => {
  if (shared === null || shared.fetchImpl !== fetch) {
    const promise = fetch("/api/settings")
      .then((res) => (res.ok ? res.json() : Promise.reject(new Error("read failed"))))
      .then((body: unknown) =>
        body !== null && typeof body === "object" && "safeMode" in body
          ? body.safeMode === true
          : false,
      )
      .catch(() => false);
    shared = { fetchImpl: fetch, promise };
  }
  return shared.promise;
};

export const useSafeMode = (): boolean => {
  const [safeMode, setSafeMode] = useState(false);
  useEffect(() => {
    let alive = true;
    void readSafeMode().then((value) => {
      if (alive) setSafeMode(value);
    });
    return () => {
      alive = false;
    };
  }, []);
  return safeMode;
};
