import { useEffect, useRef, useState } from "react";

import { AvatarRequestError, uploadAvatarFile } from "../lib/avatar-client";

// 「こだわってつくる」で選んだ顔は、確認画面へ送る前に取り込む。File は画面をまたいで
// 持ち運べず、下書きに残せるのは参照だけのため。キャラを作る前なので、失敗しても半端な子は残らない。
export const useWizardFaceUpload = () => {
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // state の反映を待たずに二度押しを止める。
  const busy = useRef(false);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  // null は「進まない」（失敗・二度押し・画面を離れた後の応答）。
  const upload = async (file: File): Promise<string | null> => {
    if (busy.current) return null;
    busy.current = true;
    setSending(true);
    setError(null);
    try {
      const avatarRef = await uploadAvatarFile(undefined, file);
      return alive.current ? avatarRef : null;
    } catch (cause) {
      setError(cause instanceof AvatarRequestError ? cause.message : "顔を送れませんでした。");
      return null;
    } finally {
      busy.current = false;
      setSending(false);
    }
  };

  return { sending, error, upload, clearError: () => setError(null) };
};
