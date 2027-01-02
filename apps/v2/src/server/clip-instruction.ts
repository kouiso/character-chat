import { MOTION_HINT } from "./video-generation";

export type StoredInstruction = {
  instruction: string | null;
  prompt: string;
  sourcePrompt: string | null;
};

// instruction 列の無かった頃の行は prompt から戻す。指定が無かった行の prompt は元画像の
// 英語の語なので、元画像と同じか、元画像が消えて比べられない時は出さない。
export const readInstruction = (row: StoredInstruction): string => {
  if (row.instruction !== null) return row.instruction;
  if (row.sourcePrompt === null) return "";
  const body = row.prompt.endsWith(`, ${MOTION_HINT}`)
    ? row.prompt.slice(0, -`, ${MOTION_HINT}`.length)
    : row.prompt;
  return body === row.sourcePrompt ? "" : body;
};
