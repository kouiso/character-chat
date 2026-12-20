// 台詞の声の調子ごとの声色の差分（RIT-212）。キャラの声（RIT-210 の段から引いた値）に当てる。
// 値は RIT-212 の「もと未決 4」の既定の案。耳での最後の判断は持ち主が確かめる。
import type { Tone } from "@v2/judge";

import type { VoiceScales } from "./voice-presets";

type ToneDelta = {
  // 速さと抑揚は掛け、高さは足す。高さは 0 を中心に正負へ振れる値なので、掛けると 0 の声で効かん。
  speedScale: number;
  pitchScale: number;
  intonationScale: number;
};

export const TONE_VOICE_DELTA: Record<Tone, ToneDelta> = {
  normal: { speedScale: 1, pitchScale: 0, intonationScale: 1 },
  joy: { speedScale: 1.05, pitchScale: 0.02, intonationScale: 1.15 },
  anger: { speedScale: 1.05, pitchScale: -0.01, intonationScale: 1.25 },
  sorrow: { speedScale: 0.9, pitchScale: -0.03, intonationScale: 0.8 },
  fun: { speedScale: 1.08, pitchScale: 0.03, intonationScale: 1.2 },
  whisper: { speedScale: 0.9, pitchScale: -0.02, intonationScale: 0.7 },
};

// RIT-210 の範囲（RIT-212 NFR-4）。端の段に差分が重なっても読み上げ機が崩れた声を出さん幅。
const SPEED_RANGE = [0.5, 2] as const;
const PITCH_RANGE = [-0.15, 0.15] as const;
const INTONATION_RANGE = [0, 2] as const;

const clamp = (value: number, [min, max]: readonly [number, number]): number =>
  Math.min(Math.max(value, min), max);

// 掛け算の端数（1.2×1.08 が 1.2960000000000003 等）を読み上げ機へ送らんよう 3 桁で丸める。
const round = (value: number): number => Math.round(value * 1000) / 1000;

export const applyToneDelta = (scales: VoiceScales, tone: Tone | undefined): VoiceScales => {
  const delta = TONE_VOICE_DELTA[tone ?? "normal"];
  return {
    speedScale: round(clamp(scales.speedScale * delta.speedScale, SPEED_RANGE)),
    pitchScale: round(clamp(scales.pitchScale + delta.pitchScale, PITCH_RANGE)),
    intonationScale: round(clamp(scales.intonationScale * delta.intonationScale, INTONATION_RANGE)),
  };
};
