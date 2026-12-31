// 会話画面の声（RIT-211）。自動再生・声で聞く・止める・失敗の札の置き場を 1 か所にまとめる。
// 鳴らすのは鳴らし手（lib/voice-player.ts）。ここは会話画面の出来事を鳴らし手の言葉へ直すだけ。
import { useCallback, useEffect, useRef } from "react";

import type { ChatBubble } from "../lib/chat-session";
import { voicePlayer } from "../lib/voice-player";
import { splitVoiceSegments } from "../lib/voice-segments";
import { useVoiceAutoplay } from "./use-voice-autoplay";
import { useVoicePlayer } from "./use-voice-player";

// 自動再生の返事を見分ける頭。requestId は送信ごとに新しく、再生成も別の版になる。
export type VoiceTurn = { conversationId: string; baseTurn: number; requestId: string };

const turnReplyKey = (turn: VoiceTurn) =>
  `${turn.conversationId}:${turn.baseTurn}:${turn.requestId}`;

// 履歴の吹き出しの返事。保存済みの行の id が版を見分ける。
export const bubbleReplyKey = (conversationId: string, bubble: ChatBubble): string | null =>
  bubble.id === undefined ? null : `${conversationId}:${bubble.turn ?? 0}:${bubble.id}`;

export const useChatVoice = ({
  characterId,
  conversationKey,
  callOpen,
}: {
  characterId: string;
  conversationKey: string | null;
  callOpen: boolean;
}) => {
  const { on: autoplayOn, refresh: refreshAutoplay } = useVoiceAutoplay();
  const state = useVoicePlayer();
  // この画面を開いてから送った発言。開く前から在った返事は自動再生しない。
  // 止める・声で聞く・作り直しの後は空にする。小出しの残りの塊で鳴り直さないため。
  const sentHere = useRef(new Set<string>());
  // いちばん新しい返事として鳴らした物（自動再生・「＋」の声で聞く）。小出しの途中は行の id が無いため。
  const latestReply = useRef<string | null>(null);
  const callOpenRef = useRef(callOpen);

  useEffect(() => {
    callOpenRef.current = callOpen;
    // 通話を始めたら会話画面の声は止める（通話が声を握る）。閉じた後に小出しの残りで鳴り直さない。
    if (!callOpen) return;
    sentHere.current.clear();
    voicePlayer.stop();
  }, [callOpen]);

  // 別の会話・別の画面へ移ったら止め、自動再生で鳴らした印も捨てる。
  useEffect(
    () => () => {
      voicePlayer.stop();
      voicePlayer.resetPlayed();
    },
    [characterId, conversationKey],
  );

  const enqueue = useCallback(
    (replyKey: string, seq: number, text: string, source: "autoplay" | "manual") =>
      voicePlayer.enqueue(
        splitVoiceSegments(text).map((segment, index) => ({
          key: `${replyKey}:${seq}:${index}`,
          characterId,
          ...segment,
        })),
        { source },
      ),
    [characterId],
  );

  // 送信を押した操作の中で同期に呼ぶ。鳴っている声を止め、この要素に再生の許しを取る。
  const beforeSend = useCallback(
    (turn: VoiceTurn) => {
      // 通話からの送信は通話が読み上げる。会話画面の声には数えず、要素にも触らない。
      if (callOpenRef.current) return;
      sentHere.current.add(turn.requestId);
      refreshAutoplay();
      voicePlayer.stop();
      voicePlayer.unlock();
    },
    [refreshAutoplay],
  );

  // 塊が画面に出た時（小出しの時刻）に、その塊の台詞を後ろへ足す。
  const autoplayChunk = useCallback(
    (turn: VoiceTurn, seq: number, text: string) => {
      if (!autoplayOn.current || callOpenRef.current || !sentHere.current.has(turn.requestId))
        return;
      const replyKey = turnReplyKey(turn);
      latestReply.current = replyKey;
      enqueue(replyKey, seq, text, "autoplay");
    },
    [autoplayOn, enqueue],
  );

  // 「声で聞く」。前を止め、押した操作の中で許しを取ってから最初から鳴らす。
  const listen = useCallback(
    (replyKey: string, text: string, options: { latest?: boolean } = {}) => {
      sentHere.current.clear();
      voicePlayer.stop();
      voicePlayer.unlock();
      if (options.latest) latestReply.current = replyKey;
      enqueue(replyKey, 0, text, "manual");
    },
    [enqueue],
  );

  const stop = useCallback(() => {
    sentHere.current.clear();
    voicePlayer.stop();
  }, []);

  const retry = () => {
    voicePlayer.unlock();
    voicePlayer.retry();
  };

  // 失敗の札を出す吹き出しの位置（無ければ -1）。失敗した返事が保存済みの吹き出しで見えていれば
  // そこだけに出す。いちばん新しい返事として鳴らした物は、小出しの途中で行の id が無いので、
  // いちばん新しい返事の吹き出しに出す。
  const indexOfReply = (
    replyKey: string,
    replyKeys: Array<string | null>,
    latestIndex: number,
  ): number => {
    const shown = replyKeys.indexOf(replyKey);
    if (shown >= 0) return shown;
    return replyKey === latestReply.current ? latestIndex : -1;
  };
  const failedCardIndex = (replyKeys: Array<string | null>, latestIndex: number): number =>
    state.status === "failed" ? indexOfReply(state.failedReplyKey, replyKeys, latestIndex) : -1;
  const isSpeaking = (replyKey: string): boolean =>
    (state.status === "preparing" || state.status === "playing") && state.replyKey === replyKey;
  // 声を用意している・鳴らしている返事の位置（無ければ -1）。
  const speakingIndex = (replyKeys: Array<string | null>, latestIndex: number): number =>
    state.status === "preparing" || state.status === "playing"
      ? indexOfReply(state.replyKey, replyKeys, latestIndex)
      : -1;

  return {
    state,
    beforeSend,
    autoplayChunk,
    listen,
    retry,
    stop,
    failedCardIndex,
    speakingIndex,
    isSpeaking,
  };
};
