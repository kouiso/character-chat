import {
  listGroupHistory,
  listGroupMembers,
  listGroupMemories,
  readGroupSetting,
  rememberGroupEvent,
  saveGroupMessage,
} from "@v2/db";
import { extractVoice, stripToneTags, voiceCheck } from "@v2/judge";

import { MINOR_PROMPT_LINE } from "./minor-guard";
import { resolveProvider } from "./openrouter-lookup";

import type { BaseChatModel } from "@langchain/core/language_models/chat_models";
import type { GroupMessage, GroupSetting } from "@v2/db";
import type { V2Db } from "@v2/db";

const HISTORY_TAIL = 12;
const MEMORY_LIMIT = 8;

// 次に話すキャラを選ぶ節: 直前の発言者は外し、話した回数が一番少ない人を取る。
// 2人以上いれば同じ人が連続で話すこと自体が起きんので「5回連続」は構造上ありえん。
export const pickNextSpeaker = (
  members: string[],
  history: Pick<GroupMessage, "speakerCharacterId">[],
): string | null => {
  const candidates = members.filter((id) => history.at(-1)?.speakerCharacterId !== id);
  if (candidates.length === 0) return members[0] ?? null;
  const counts = new Map<string, number>(candidates.map((id) => [id, 0]));
  for (const row of history) {
    if (row.speakerCharacterId && counts.has(row.speakerCharacterId)) {
      counts.set(row.speakerCharacterId, (counts.get(row.speakerCharacterId) ?? 0) + 1);
    }
  }
  // candidates は members 順に保たれてるので、最小回数の先頭が決定的に選ばれる
  return candidates.reduce((a, b) => ((counts.get(a) ?? 0) <= (counts.get(b) ?? 0) ? a : b));
};

export type GroupCharacter = { name: string; systemPrompt: string };

export type GroupTurnDeps = {
  db: V2Db;
  model: BaseChatModel;
  loadCharacter: (characterId: string) => Promise<GroupCharacter | null>;
  // 実行先の記録用（RIT-100）。invoke の応答 id（gen-…）から provider を引く。
  providerLookup?: (upstreamId: string) => Promise<string | null>;
  now?: () => number;
};

// 消した子は話し手にも顔ぶれにも入れない。メンバーの行だけが残っていても同じ。
export const listPresentMembers = async (
  deps: Pick<GroupTurnDeps, "db" | "loadCharacter">,
  groupId: string,
): Promise<{ id: string; character: GroupCharacter }[]> => {
  const present: { id: string; character: GroupCharacter }[] = [];
  for (const { characterId } of await listGroupMembers(deps.db, groupId)) {
    const character = await deps.loadCharacter(characterId);
    if (character) present.push({ id: characterId, character });
  }
  return present;
};

// 声の調子のしるし（RIT-212）は先に札ごと剥がす。下の正規表現は札だけを消して中身を残すので、
// tone を足すだけでは「whisper」が本文に残る。
const stripTags = (raw: string): string =>
  stripToneTags(raw)
    .replace(/<\/?(?:response|action|dialogue|inner|think)[^>]*>/g, "")
    .trim()
    .slice(0, 2000);

// 利用者が選んでいない項目は行ごと出さない（指示を勝手に足さない）
const settingLines = (setting: GroupSetting | null): string[] => [
  setting?.scene ? `場面: ${setting.scene}` : "",
  setting?.userRole ? `ユーザーの立場: ${setting.userRole}` : "",
  setting?.lead === "user" ? "この場の主導: ユーザー" : "",
  setting?.lead === "member" ? "この場の主導: キャラクター" : "",
];

const buildGroupPrompt = (
  speaker: GroupCharacter,
  names: Map<string, string>,
  memories: string[],
  history: GroupMessage[],
  setting: GroupSetting | null,
): string => {
  const historyText = history
    .slice(-HISTORY_TAIL)
    .map((row) =>
      row.speakerCharacterId === null
        ? `ユーザー: ${row.content}`
        : `${names.get(row.speakerCharacterId) ?? "削除された子"}: ${row.content}`,
    )
    .join("\n");
  return [
    speaker.systemPrompt,
    "",
    `【指示】あなたは${speaker.name}として、複数人の場で会話に参加しています。`,
    `同じ場のメンバー: ${[...names.values()].join("、")}`,
    ...settingLines(setting),
    "自分の番が来たので一言から数文で発言してください。他のキャラの発言や口調を真似せず、自分の話し方を保ってください。",
    memories.length ? `この場で覚えていること:\n${memories.map((m) => `- ${m}`).join("\n")}` : "",
    historyText ? `場の流れ:\n${historyText}` : "",
    "",
    "発言だけを出力してください。",
    MINOR_PROMPT_LINE,
  ]
    .filter((line) => line !== "")
    .join("\n");
};

// 生成行の外部参照キー。呼び出し側が渡した id を優先し、無ければ上流の gen- id を使う。
const generationRef = (primary: string | undefined, fallback: string | null): string | undefined =>
  primary ?? fallback ?? undefined;

// 実行先が索引待ちで "unknown" のまま保存された時だけ、遅延解決用の鍵を返す。
const pendingProviderKey = (
  messageId: string,
  upstreamId: string | null,
  provider: string | null,
): { messageId: string; upstreamId: string } | Record<string, never> =>
  upstreamId !== null && provider === "unknown" ? { messageId, upstreamId } : {};

// 1ターン回す: 話者選定→生成→声検査→保存→メンバー全員の記憶へ。
export const runGroupTurn = async (
  deps: GroupTurnDeps,
  input: { groupId: string; generationId?: string },
): Promise<{
  speakerCharacterId: string;
  text: string;
  voiceMismatch: number;
  // 実行先の遅延解決に必要な行と鍵（RIT-100）。引けなかった時だけ埋まる。
  messageId?: string;
  upstreamId?: string;
} | null> => {
  const present = await listPresentMembers(deps, input.groupId);
  const memberIds = present.map((member) => member.id);
  const history = await listGroupHistory(deps.db, input.groupId);
  const speakerId = pickNextSpeaker(memberIds, history);
  const speaker = present.find((member) => member.id === speakerId)?.character;
  if (!speakerId || !speaker) return null;

  // 表示名は発言ラベルのためだけに使う（混ざらんよう speaker 名を明示）
  const names = new Map(present.map((member) => [member.id, member.character.name]));
  const memories = await listGroupMemories(deps.db, {
    groupId: input.groupId,
    characterId: speakerId,
    limit: MEMORY_LIMIT,
  });
  const setting = await readGroupSetting(deps.db, input.groupId);
  const prompt = buildGroupPrompt(speaker, names, memories, history, setting);

  const response = await deps.model.invoke([{ role: "user", content: prompt }]);
  const text = stripTags(typeof response.content === "string" ? response.content : "");
  if (!text) return null;

  const voice = extractVoice(speaker.systemPrompt);
  const result = voiceCheck(text, voice, speaker.name);
  // 混ざり記録は一人称・呼称・三人称の違反に語尾の不一致も数える（RIT-112 の検査対象）。
  const voiceMismatch = result.ok && !result.endingsMismatch ? 0 : 1;

  const { provider, upstreamId } = await resolveProvider(response.id, deps.providerLookup);

  const now = deps.now?.() ?? Date.now();
  const saved = await saveGroupMessage(deps.db, {
    groupId: input.groupId,
    speakerCharacterId: speakerId,
    content: text,
    voiceMismatch,
    generationId: generationRef(input.generationId, upstreamId),
    provider,
    now,
  });
  // 決まり: その場にいる全員がその場の出来事を覚える。不参加者には何も書かれん。
  await rememberGroupEvent(deps.db, {
    groupId: input.groupId,
    characterIds: memberIds,
    content: `${speaker.name}: ${text}`,
    now,
  });
  // unknown のまま入った分は呼び出し側が /generation の索引待ちで引き直す。
  return {
    speakerCharacterId: speakerId,
    text,
    voiceMismatch,
    ...pendingProviderKey(saved.id, upstreamId, provider),
  };
};

// ユーザーの発言を場へ積む（話者 NULL）。保存だけして次ターンは runGroupTurn が回す。
export const postUserToGroup = async (
  db: V2Db,
  input: { groupId: string; content: string; now?: number },
): Promise<void> => {
  const now = input.now ?? Date.now();
  await saveGroupMessage(db, {
    groupId: input.groupId,
    speakerCharacterId: null,
    content: input.content,
    now,
  });
  const members = await listGroupMembers(db, input.groupId);
  await rememberGroupEvent(db, {
    groupId: input.groupId,
    characterIds: members.map((m) => m.characterId),
    content: `ユーザー: ${input.content}`,
    now,
  });
};
