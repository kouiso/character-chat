// 応答テキストのレイヤ分割（chat-message から共有化・RIT-212 でも使う）。
// <scene><action><inner><narration> 等のタグで種別を区切る。タグ無しは dialogue。
import { toTone, type Tone } from "@v2/judge";

export type LayerKind = "scene" | "action" | "dialogue" | "inner" | "narration";
// tone は台詞の声の調子（RIT-212）。<tone> の札が直前に在った台詞の層にだけ付く。
export type MessageLayer = { kind: LayerKind; text: string; tone?: Tone };

export const LAYER_LABELS: Record<LayerKind, string> = {
  scene: "状況",
  action: "描写",
  dialogue: "台詞",
  inner: "心の声",
  narration: "地の文",
};

// tone は層ではなく直後の台詞へのしるし。中身（「whisper」等）を画面に出さんよう札として読む。
export const RESPONSE_TAGS = ["response", "tone", ...Object.keys(LAYER_LABELS)];

const isLayerKind = (tag: string): tag is LayerKind => Object.hasOwn(LAYER_LABELS, tag);

const streamingSource = (text: string, streaming: boolean): string => {
  if (!streaming) return text;
  const lastBracket = text.lastIndexOf("<");
  if (lastBracket === -1) return text;
  const tail = text.slice(lastBracket);
  // token がタグの途中で切れても、次の token まで制御文字を本文へ出さない。
  return RESPONSE_TAGS.some((tag) => `<${tag}>`.startsWith(tail) || `</${tag}>`.startsWith(tail))
    ? text.slice(0, lastBracket)
    : text;
};

type LayerState = {
  source: string;
  layers: MessageLayer[];
  kind: LayerKind;
  cursor: number;
  insideLayer: boolean;
  insideTone: boolean;
  // 描写や心の声の中で開いたしるし。閉じても次の台詞へ持ち越さない。
  toneInLayer: boolean;
  pendingTone: Tone | null;
  pendingWhitespace: string;
};

const append = (state: LayerState, end: number) => {
  const content = state.source.slice(state.cursor, end);
  if (content.trim()) {
    const text = state.pendingWhitespace + content;
    // 札の間の改行が台詞の頭に付くと、吹き出しの上に空行が出る。字下げは残す。
    const layer: MessageLayer = {
      kind: state.kind,
      text: state.kind === "dialogue" ? text.replace(/^(?:[^\S\n]*\n)+/, "") : text,
    };
    // しるしは直後の 1 つの台詞にだけ効く。間に描写などが挟まったら効く先が無いので捨てる。
    if (state.pendingTone && state.kind === "dialogue") layer.tone = state.pendingTone;
    state.pendingTone = null;
    state.layers.push(layer);
    state.pendingWhitespace = "";
  } else if (content && !state.insideLayer) {
    state.pendingWhitespace += content;
  }
};

// <tone> の中身は層にせず、閉じた時に次の台詞へのしるしとして持つ。
const readToneTag = (state: LayerState, index: number, closing: boolean) => {
  if (closing) {
    if (state.insideTone && !state.toneInLayer) {
      state.pendingTone = toTone(state.source.slice(state.cursor, index));
    }
    state.insideTone = false;
    return;
  }
  append(state, index);
  state.insideTone = true;
  state.toneInLayer = state.insideLayer;
  // 描写や心の声の中に置かれたしるしは効く先が無い。層の種類は変えず、しるしだけ捨てる
  //（台詞へ変えると心の声が台詞として見え、読み上げられてしまう）。
  if (!state.insideLayer) state.kind = "dialogue";
};

const readLayerTag = (state: LayerState, tag: string, index: number, closing: boolean) => {
  // 閉じていない <tone> の後に札が来たら、しるしの中身は効く先が分からんので画面に出さず捨てる。
  if (state.insideTone) state.cursor = index;
  state.insideTone = false;
  append(state, index);
  state.insideLayer = tag !== "response" && !closing;
  if (tag === "response") return;
  if (closing) state.kind = "dialogue";
  else if (isLayerKind(tag)) state.kind = tag;
};

export const messageLayers = (text: string, streaming: boolean): MessageLayer[] => {
  const state: LayerState = {
    source: streamingSource(text, streaming),
    layers: [],
    kind: "dialogue",
    cursor: 0,
    insideLayer: false,
    insideTone: false,
    toneInLayer: false,
    pendingTone: null,
    pendingWhitespace: "",
  };
  for (const match of state.source.matchAll(/<(\/?)([a-z][a-z-]*)>/g)) {
    const tag = match[2];
    if (!RESPONSE_TAGS.includes(tag)) continue;
    const closing = Boolean(match[1]);
    if (tag === "tone") readToneTag(state, match.index, closing);
    else readLayerTag(state, tag, match.index, closing);
    state.cursor = match.index + match[0].length;
  }
  // 流れている途中で <tone> が閉じていない時、書きかけのしるし（「whi」）を画面に出さない。
  if (!state.insideTone) append(state, state.source.length);
  const last = state.layers.at(-1);
  if (last) last.text += state.pendingWhitespace;
  return state.layers;
};
