// 返事の作り直し（板 TalkWaiting 4）。待っている間の印と「止める」を持つ。
import { useState } from "react";

import { regenerateBranch, type BranchSibling } from "../lib/branch";
import { stopChatTurn } from "../lib/chat-session";

type Running = { conversationId: string; requestId: string };

export const useRegenerate = (characterId: string, onError: (message: string) => void) => {
  const [running, setRunning] = useState<Running | null>(null);
  const [stopping, setStopping] = useState(false);

  // 止めた時は null。
  const regenerate = async (
    conversationId: string,
    turn: number,
  ): Promise<BranchSibling[] | null> => {
    const requestId = crypto.randomUUID();
    setRunning({ conversationId, requestId });
    try {
      return await regenerateBranch(characterId, conversationId, turn, requestId);
    } finally {
      setRunning(null);
      setStopping(false);
    }
  };

  const stop = async () => {
    if (!running || stopping) return;
    setStopping(true);
    try {
      // 生成している側は部屋に付いた印を見て止まる。終わりは regenerate の返りで分かる。
      await stopChatTurn(
        characterId,
        running.conversationId,
        running.requestId,
        null,
        new AbortController().signal,
      );
    } catch (cause) {
      setStopping(false);
      onError(cause instanceof Error ? cause.message : "止められませんでした。");
    }
  };

  return { running: running !== null, stopping, regenerate, stop };
};
