// 返事を声で鳴らす単位（一節）へ切る（RIT-211）。鳴らすのは台詞の層だけ（描写・心の声は読まない）。
// 一節を短くすると最初の音が早く出る。読み上げ機の合成が目標の 3 秒に収まる長さで頭打ちにする。
import { messageLayers } from "./message-layers";

import type { Tone } from "@v2/judge";

// tone は台詞の声の調子（RIT-212）。normal は声の差分が 0 なので付けず、送る量を増やさん。
export type VoiceLine = { text: string; tone?: Tone };

export const MAX_SEGMENT_LENGTH = 120;

const stripTags = (text: string): string => text.replace(/<[^>]*>/g, "");

const END_MARKS = new Set(["。", "！", "？", "!", "?", "…", "\n"]);

// 区切りの記号の後で切り、記号は前の一節に残す（「ん。」）。続く記号はまとめて 1 つの区切り。
// 区切りの直後で始まる「…」は次の台詞の頭なので、次の一節に付ける（「…座れば。」）。
const sentencesOf = (text: string): string[] => {
  const sentences: string[] = [];
  let current = "";
  let closing = false;
  let previous = "";
  for (const char of text) {
    const mark = END_MARKS.has(char);
    const opensNext = char === "…" && previous !== "…";
    if (closing && (!mark || opensNext)) {
      sentences.push(current);
      current = "";
      closing = false;
    }
    current += char;
    // 記号だけの頭（「…」）では閉じない。中身が在る時だけ、記号の連なりの終わりで閉じる。
    if (mark && [...current].some((c) => !END_MARKS.has(c))) closing = true;
    previous = char;
  }
  sentences.push(current);
  return sentences;
};

const chop = (sentence: string): string[] => {
  const pieces: string[] = [];
  const chars = [...sentence];
  for (let start = 0; start < chars.length; start += MAX_SEGMENT_LENGTH) {
    pieces.push(chars.slice(start, start + MAX_SEGMENT_LENGTH).join(""));
  }
  return pieces;
};

export const splitVoiceSegments = (text: string): VoiceLine[] =>
  messageLayers(text, false)
    .filter((layer) => layer.kind === "dialogue")
    .flatMap((layer) => {
      // normal も渡す。差分は 0 でも、toneSpeakers.normal の話者を選ぶのに要るため。
      const tone = layer.tone ? { tone: layer.tone } : {};
      return sentencesOf(stripTags(layer.text))
        .map((sentence) => sentence.trim())
        .filter((sentence) => sentence.length > 0)
        .flatMap(chop)
        .map((piece) => ({ text: piece, ...tone }));
    });
