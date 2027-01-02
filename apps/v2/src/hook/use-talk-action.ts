// 返事と発言の操作（作り直す・別の返事・戻る・しおり・評価・書き直し）。失敗は操作ごとの札にする。
import type { RefObject } from "react";

import { runBranchAction, type BranchSibling } from "../lib/branch";
import type { ChatBubble } from "../lib/chat-session";

import type { useTalkFailure } from "../component/talk-action-failure";
import { useRewrite } from "./use-rewrite";

type ToggleInput = { messageId: string; kind: "bookmark" | "feedback"; value?: 1 | -1 };

export const useTalkAction = ({
  characterId,
  conversationId,
  bubbles,
  failure,
  reload,
  regenerate,
  stopVoice,
  toggleMark,
  onRewound,
}: {
  characterId: string;
  conversationId: RefObject<string | null>;
  bubbles: RefObject<ChatBubble[]>;
  failure: ReturnType<typeof useTalkFailure>;
  reload: () => Promise<void>;
  regenerate: (conversationId: string, turn: number) => Promise<BranchSibling[] | null>;
  stopVoice: () => void;
  toggleMark: (input: ToggleInput, onError: () => void) => void;
  onRewound: (turn: number) => void;
}) => {
  const regenerateReply = async (turn: number) => {
    const target = conversationId.current;
    if (!target) return;
    failure.clear("regenerate");
    stopVoice();
    try {
      const siblings = await regenerate(target, turn);
      if (siblings) rewrite.noteRegenerated(turn, siblings);
    } catch {
      failure.report("regenerate", () => void regenerateReply(turn));
      return;
    }
    await reload();
  };

  const rewrite = useRewrite({
    characterId,
    conversationId,
    bubbles,
    reload,
    regenerate: regenerateReply,
    report: failure.report,
    clear: failure.clear,
  });

  const activateReply = async (messageId: string) => {
    const target = conversationId.current;
    if (!target) return;
    failure.clear("activate");
    try {
      await runBranchAction(characterId, target, { action: "activate", messageId });
    } catch {
      failure.report("activate", () => void activateReply(messageId));
      return;
    }
    await reload();
  };

  const rewindFrom = async (turn: number) => {
    const target = conversationId.current;
    if (!target) return;
    failure.clear("truncate");
    try {
      await runBranchAction(characterId, target, { action: "truncate", fromTurn: turn });
    } catch {
      failure.report("truncate", () => void rewindFrom(turn));
      return;
    }
    rewrite.cancel();
    rewrite.dropFlow();
    onRewound(turn);
    await reload();
  };

  const toggleMessage = (
    messageId: string,
    kind: ToggleInput["kind"],
    value: ToggleInput["value"],
    onFailed: () => void,
  ) => {
    failure.clear(kind);
    toggleMark({ messageId, kind, value }, () => {
      onFailed();
      failure.report(kind, () => toggleMessage(messageId, kind, value, onFailed));
    });
  };

  return { regenerateReply, activateReply, rewindFrom, toggleMessage, rewrite };
};
