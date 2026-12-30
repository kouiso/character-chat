import { useEffect, useState } from "react";

// セーフモードの読み取り。保存は /api/settings（D1 が正本）。
// 画面に心の声の層が並ぶので、呼び出しごとに打たず済むよう結果をモジュールで分け合う。
// 試験で fetch を差し替えた時は読み直す（本番では変わらんので1回だけになる）。
// 未取得と読み取りの失敗は undefined で、セーフかどうか分からん間は心の声を出さん
// （塞ぐのが目的の機能なので、分からん時に出す方が害）。失敗は残さず次のマウントで読み直す。
let shared: { fetchImpl: typeof fetch; promise: Promise<boolean | undefined> } | null = null;

const readSafeMode = (): Promise<boolean | undefined> => {
  if (shared === null || shared.fetchImpl !== fetch) {
    const promise = fetch("/api/settings")
      .then((res) => (res.ok ? res.json() : Promise.reject(new Error("read failed"))))
      .then((body: unknown) =>
        body !== null && typeof body === "object" && "safeMode" in body
          ? body.safeMode === true
          : false,
      )
      .catch(() => undefined);
    const tracked = promise.then((value) => {
      if (value === undefined && shared?.promise === tracked) {
        shared = null;
      }
      return value;
    });
    shared = { fetchImpl: fetch, promise: tracked };
  }
  return shared.promise;
};

// 切り替えを、もう出ている心の声の層にも届ける。届けんと、ON にしても開いている会話の
// 心の声が出たままになる（塞ぐための切替なのに、画面を開き直すまで効かない）。
const listeners = new Set<(value: boolean) => void>();

export const useSafeMode = (): boolean | undefined => {
  const [safeMode, setSafeMode] = useState<boolean | undefined>(undefined);
  useEffect(() => {
    let alive = true;
    // 切替の知らせを受けた後は、それより前に出した読み取りの答えを当てない（古い値で戻さない）。
    let notified = false;
    void readSafeMode().then((value) => {
      if (alive && !notified) setSafeMode(value);
    });
    const listener = (value: boolean) => {
      notified = true;
      setSafeMode(value);
    };
    listeners.add(listener);
    return () => {
      alive = false;
      listeners.delete(listener);
    };
  }, []);
  return safeMode;
};

// 保存に成功した時は正本（D1）が変わっているので、読み取りの分け合いも同じ値へそろえる。
// そろえんと、塞ぐために切り替えた直後の画面で古い値のまま心の声が出続ける。
export const writeSafeModeCache = (value: boolean): void => {
  shared = { fetchImpl: fetch, promise: Promise.resolve(value) };
  for (const listener of listeners) listener(value);
};

// 読み取りに失敗すると心の声は黙って消えるので、失敗を画面へ出してやり直せるようにする（板 TalkError）。
export const useSafeModeFailure = () => {
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let alive = true;
    // useSafeMode と同じで、切替の後に届いた古い失敗は当てない。
    let notified = false;
    void readSafeMode().then((value) => {
      if (alive && !notified) setFailed(value === undefined);
    });
    const listener = () => {
      notified = true;
      setFailed(false);
    };
    listeners.add(listener);
    return () => {
      alive = false;
      listeners.delete(listener);
    };
  }, []);
  const retry = () => {
    const reading = readSafeMode();
    void reading.then((value) => {
      // 読んでいる間に切り替えると分け合いが差し替わる。古い応答で上書きしない。
      if (value !== undefined && shared?.promise === reading) writeSafeModeCache(value);
    });
  };
  return { failed, retry };
};
