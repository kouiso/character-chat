// 鳴らし手の今の状態を画面へ配る。SSR では鳴っていない事にする。
import { useSyncExternalStore } from "react";

import { voicePlayer, type VoicePlayerState } from "../lib/voice-player";

const IDLE: VoicePlayerState = { status: "idle" };

export const useVoicePlayer = (): VoicePlayerState =>
  useSyncExternalStore(voicePlayer.subscribe, voicePlayer.getState, () => IDLE);
