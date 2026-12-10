// 伏線の指示文と <unlock> 印の取り扱い（#373）。
// 印は生成記録の rawOutput には残すが、画面・履歴へは出さん。

import {
  FORESHADOW_CONDITION_MAX,
  FORESHADOW_HINT_MAX,
  FORESHADOW_PROMPT_LIMIT,
  FORESHADOW_REVEAL_MAX,
} from "@v2/db";

import type { ForeshadowPromptContext } from "@v2/db";

export const FORESHADOW_BLOCK_HEADER = "【伏線】\n";

const INSTRUCTION =
  '伏線の解放条件をこのターンの流れが満たしたと判断した時だけ、返事の <response> の中へ <unlock id="識別子"/> を置く。候補に無い識別子や解放済みの識別子は出さない。印そのものは読者へ見せるな。解放済みの内容だけを会話へ反映し、未解放の伏線は hint までしか明かすな。';

// hint・condition・reveal は利用者の入力なので、節の行構造へ紛れ込まんよう
// 指示文へ載せる時だけ空白を畳む。D1 に保存する本文自体は変えん。
const singleLine = (text: string): string => text.replace(/\s+/g, " ");

const candidateLine = (entry: ForeshadowPromptContext["candidates"][number]): string =>
  `未解放 ${entry.id}: hint=${singleLine(entry.hint)} / condition=${singleLine(entry.condition)}`;

const revealedLine = (entry: ForeshadowPromptContext["revealed"][number]): string =>
  `解放済み ${entry.id}: reveal=${singleLine(entry.reveal)}`;

// 伏線だけで設定資料層を食い潰さんための上限。id は addForeshadow が UUID で採番するので、
// 件数と各項目の上限を全部使った形をそのまま測る。行の書式を変えた時も上限が追従するようにする。
const UUID_CHARACTERS = 36;
const maxCandidateLine = candidateLine({
  id: "0".repeat(UUID_CHARACTERS),
  hint: "0".repeat(FORESHADOW_HINT_MAX),
  condition: "0".repeat(FORESHADOW_CONDITION_MAX),
});
const maxRevealedLine = revealedLine({
  id: "0".repeat(UUID_CHARACTERS),
  reveal: "0".repeat(FORESHADOW_REVEAL_MAX),
});
export const FORESHADOW_CONTEXT_CHARACTERS =
  (FORESHADOW_BLOCK_HEADER + INSTRUCTION).length +
  FORESHADOW_PROMPT_LIMIT * (maxCandidateLine.length + 1) +
  FORESHADOW_PROMPT_LIMIT * (maxRevealedLine.length + 1);

// 未解放を先に入れ、解放済みを後へ足す。件数と各項目の上限内では落ちないが、
// 想定外に長い識別子が紛れた時だけ、指示文全体を壊さんように末尾側を諦める。
export const buildForeshadowBlock = (context: ForeshadowPromptContext | null): string | null => {
  if (!context) return null;
  const lines = [FORESHADOW_BLOCK_HEADER + INSTRUCTION];
  let length = lines[0].length;
  let added = 0;
  const add = (line: string): boolean => {
    const nextLength = length + line.length + 1;
    if (nextLength > FORESHADOW_CONTEXT_CHARACTERS) return false;
    lines.push(line);
    length = nextLength;
    added += 1;
    return true;
  };
  for (const entry of context.candidates.slice(0, FORESHADOW_PROMPT_LIMIT)) {
    if (!add(candidateLine(entry))) break;
  }
  for (const entry of context.revealed.slice(0, FORESHADOW_PROMPT_LIMIT)) {
    if (!add(revealedLine(entry))) break;
  }
  return added > 0 ? lines.join("\n") : null;
};

const UNLOCK_ID_PATTERN = /<unlock\s+id\s*=\s*["']([^"']+)["']\s*\/>/g;
// 解析できない形も画面へ出さん。末尾で切れた不完全な印も含めて落とす。
// id の中に > を含む入力は server 側の UUID では発生せん。閉じ損なった印の後へ
// 別のタグが続く時は、そのタグまで食い込まんよう < の手前で止める。
const ANY_UNLOCK_TAG_PATTERN = /<\/?unlock\b[^<>]*(?:>|(?=<)|$)/gi;

export const parseUnlockIds = (raw: string): string[] => {
  const ids: string[] = [];
  const seen = new Set<string>();
  for (const match of raw.matchAll(UNLOCK_ID_PATTERN)) {
    const id = match[1];
    if (!seen.has(id)) {
      seen.add(id);
      ids.push(id);
    }
  }
  return ids;
};

export const stripUnlockTags = (raw: string): string => raw.replace(ANY_UNLOCK_TAG_PATTERN, "");
