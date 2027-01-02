import {
  addGroupMember,
  createDb,
  createGroup,
  describeError,
  listGroupHistory,
  listGroupMembers,
  listGroups,
  logEvent,
  readGroup,
  readSafeMode,
  replaceGroupMessage,
  updateGroupMessageProvider,
  updateGroupSetting,
  withoutInnerVoice,
  type GroupMessage,
} from "@v2/db";
import { createOpenRouterModel, fakeModelCandidates } from "@v2/engine";
import { PROMPT_VERSION } from "@v2/prompt";
import { waitUntil } from "cloudflare:workers";
import { z } from "zod";

import { MAX_MESSAGE_LENGTH } from "../lib/chat-limits";
import { encodeGroupEvent, GROUP_REPLY_COUNT_MAX, type GroupEvent } from "../lib/group-event";
import {
  GROUP_LEADS,
  GROUP_MEMBERS_MAX,
  GROUP_MEMBERS_MIN,
  GROUP_PICKED_MOODS,
  GROUP_ROLE_MAX,
  GROUP_SCENE_MAX,
  GROUP_TITLE_MAX,
  type GroupLead,
} from "../lib/groups";
import { readCharacter } from "./character-data.server";
import { crossOriginError, crossSiteError } from "./cross-origin";
import {
  listPresentMembers,
  pickNextSpeaker,
  postUserToGroup,
  regenerateGroupReply,
  runGroupTurn,
  measureVoiceMismatch,
} from "./group-turn";
import { LOCAL_USER_ID } from "./identity";
import { minorSaveMessage, rejectMinorInput } from "./minor-guard";
import { createProviderLookup, retryProviderLookup } from "./openrouter-lookup";
import { getPlatform } from "./platform";
import { SSE_HEADERS } from "./sse";

import type { V2Db } from "@v2/db";

const CreateGroupBody = z.object({
  title: z.string().min(1).max(GROUP_TITLE_MAX),
  // 同じ場は2人以上で意味を持つ。1人場は通常の会話で足りる。
  characterIds: z.array(z.string().min(1)).min(GROUP_MEMBERS_MIN).max(GROUP_MEMBERS_MAX),
  scene: z.string().max(GROUP_SCENE_MAX).optional(),
  userRole: z.string().max(GROUP_ROLE_MAX).optional(),
  lead: z.enum(GROUP_LEADS).optional(),
});

// 長すぎる欄がある時に人数の文を返すと、直す所が判らない
const TOO_LONG_MESSAGES: Record<string, string> = {
  title: `グループの題は ${GROUP_TITLE_MAX.toLocaleString("ja-JP")} 文字までです。`,
  scene: `場面は ${GROUP_SCENE_MAX.toLocaleString("ja-JP")} 文字までです。`,
  userRole: `あなたの立場は ${GROUP_ROLE_MAX.toLocaleString("ja-JP")} 文字までです。`,
};

const invalidCreateMessage = (error: z.ZodError): string => {
  const tooLong = error.issues
    .filter((issue) => issue.code === "too_big")
    .map((issue) => TOO_LONG_MESSAGES[String(issue.path[0])])
    .find((message) => message !== undefined);
  return tooLong ?? "場の作成には2人以上のキャラが要ります。";
};

const PostMessageBody = z.object({
  // 本文が無い時は、利用者の発言を積まずに返事だけを作る（指名・成り行きで・もう一度）
  content: z.string().min(1).max(MAX_MESSAGE_LENGTH).optional(),
  speakers: z.array(z.string().min(1)).min(1).max(GROUP_REPLY_COUNT_MAX).optional(),
  regenerate: z.boolean().optional(),
  // この発言から後ろを消してから積む（書き直し）
  rewindTo: z.number().int().min(1).optional(),
  mood: z.enum(GROUP_PICKED_MOODS).optional(),
});
type PostMessage = z.infer<typeof PostMessageBody>;

const SettingBody = z
  .object({
    userRole: z.string().max(GROUP_ROLE_MAX),
    lead: z.enum(GROUP_LEADS),
    replyCount: z.number().int().min(1).max(GROUP_REPLY_COUNT_MAX),
    showInner: z.boolean(),
  })
  .partial();

const ChooseReplyBody = z.object({
  turn: z.number().int().min(1),
  content: z.string().min(1).max(2000),
});

const notFound = () => Response.json({ message: "場が見つかりません。" }, { status: 404 });

const loadGroupCharacter = async (characterId: string) => {
  const { ok } = await readCharacter(characterId);
  return ok ? { name: ok.name, systemPrompt: ok.systemPrompt } : null;
};

export const handleCreateGroup = async (request: Request): Promise<Response> => {
  const parsed = CreateGroupBody.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return Response.json({ message: invalidCreateMessage(parsed.error) }, { status: 400 });
  }
  const { title, scene, userRole, lead } = parsed.data;
  // 題・場面・立場は利用者が自由に書けるので、保存する前に確かめる
  const rejected = rejectMinorInput([title, scene, userRole], minorSaveMessage);
  if (rejected) return rejected;
  const { env } = await getPlatform();
  const db = createDb(env.DB);
  for (const characterId of parsed.data.characterIds) {
    if (!(await readCharacter(characterId)).ok) {
      return Response.json({ message: "存在しないキャラが含まれています。" }, { status: 404 });
    }
  }
  const now = Date.now();
  const groupId = await createGroup(db, {
    userId: LOCAL_USER_ID,
    title,
    scene,
    userRole,
    lead,
    promptVersion: PROMPT_VERSION,
    now,
  });
  for (const [position, characterId] of parsed.data.characterIds.entries()) {
    await addGroupMember(db, { groupId, characterId, position, now });
  }
  return Response.json({ id: groupId }, { status: 201 });
};

// /generation の索引待ちで引けんかった実行先は、応答を返した後で引き直して書き戻す。
const deferProviderResolution = (
  db: V2Db,
  lookup: (upstreamId: string) => Promise<string | null>,
  replies: { messageId?: string; upstreamId?: string }[],
): void => {
  for (const reply of replies) {
    if (!reply.messageId || !reply.upstreamId) continue;
    const messageId = reply.messageId;
    const upstreamId = reply.upstreamId;
    waitUntil(
      (async () => {
        const provider = await retryProviderLookup(lookup, upstreamId);
        if (provider) await updateGroupMessageProvider(db, messageId, provider);
      })(),
    );
  }
};

export type GroupViewMessage = GroupMessage & { speakerName: string | null };
export type GroupViewMember = { characterId: string; name: string; avatar: string | null };
export type GroupView = {
  group: {
    id: string;
    title: string;
    scene: string;
    userRole: string;
    lead: GroupLead;
    replyCount: number;
    showInner: boolean;
  };
  members: GroupViewMember[];
  messages: GroupViewMessage[];
};

type LoadedName = string | { name: string; avatar?: string | null } | null;

// 場の表示データ。名前解決だけ注入して API と server fn で共有する。
// 参加していた子が全員削除されても場と発言は残るので、場の行の有無で存在を決める。
export const loadGroupView = async (
  db: V2Db,
  groupId: string,
  userId: string,
  loadName: (characterId: string) => Promise<LoadedName>,
): Promise<GroupView | null> => {
  const record = await readGroup(db, groupId);
  if (record?.userId !== userId) return null;
  const members: GroupViewMember[] = [];
  // 削除した子は顔ぶれから外す（WORDING 10'）。内部の id を名前として画面に出さない。
  for (const { characterId } of await listGroupMembers(db, groupId)) {
    const loaded = await loadName(characterId);
    const character = typeof loaded === "string" ? { name: loaded, avatar: null } : loaded;
    if (!character) continue;
    members.push({ characterId, name: character.name, avatar: character.avatar ?? null });
  }
  const names = new Map(members.map((m) => [m.characterId, m.name]));
  const history = await listGroupHistory(db, groupId);
  const { title, scene, userRole, lead, replyCount, showInner } = record;
  return {
    group: { id: groupId, title, scene, userRole, lead, replyCount, showInner },
    members,
    messages: history.map((row) => ({
      ...row,
      // null はユーザーの発言。居なくなった子の発言をユーザーに化けさせない
      speakerName: row.speakerCharacterId
        ? (names.get(row.speakerCharacterId) ?? "削除された子")
        : null,
    })),
  };
};

export const loadGroupMemberName = async (characterId: string): Promise<LoadedName> => {
  const { ok } = await readCharacter(characterId);
  return ok ? { name: ok.name, avatar: ok.avatar } : null;
};

// GET /api/groups — 自分の場一覧。memberIds はフロント側で名前へ解決する。
export const handleListGroups = async (): Promise<Response> => {
  const { env } = await getPlatform();
  const db = createDb(env.DB);
  const groups = await listGroups(db, LOCAL_USER_ID);
  return Response.json({ groups });
};

const readOwnGroup = async (db: V2Db, groupId: string) => {
  const group = await readGroup(db, groupId);
  return group?.userId === LOCAL_USER_ID ? group : null;
};

export const handleGroupSetting = async (request: Request, groupId: string): Promise<Response> => {
  const requestError = crossOriginError(request) ?? crossSiteError(request);
  if (requestError) return requestError;
  const parsed = SettingBody.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return Response.json({ message: "設定を確認してください。" }, { status: 400 });
  }
  const rejected = rejectMinorInput([parsed.data.userRole], minorSaveMessage);
  if (rejected) return rejected;
  const { env } = await getPlatform();
  const db = createDb(env.DB);
  if (!(await readOwnGroup(db, groupId))) return notFound();
  await updateGroupSetting(db, groupId, parsed.data, Date.now());
  return Response.json({ saved: true });
};

const createGroupModel = async () => {
  const { env } = await getPlatform();
  if (env.APP_ENV === "test" && env.V2_FAKE_MODEL === "1") {
    return fakeModelCandidates(env)[0].model;
  }
  return createOpenRouterModel(env, { safeMode: await readSafeMode(env.DB, LOCAL_USER_ID) });
};

type TurnDeps = Parameters<typeof runGroupTurn>[0];
type Reply = NonNullable<Awaited<ReturnType<typeof runGroupTurn>>>;

// この回の話者。指名があればその順、無ければ失敗した子を除いて順番で選ぶ
const speakerAt = async (
  deps: TurnDeps,
  groupId: string,
  named: string[] | undefined,
  index: number,
  failed: readonly string[],
): Promise<string | null | undefined> => {
  if (named) return named[index];
  const present = await listPresentMembers(deps, groupId);
  return pickNextSpeaker(
    present.map((member) => member.id).filter((id) => !failed.includes(id)),
    await listGroupHistory(deps.db, groupId),
  );
};

// 会話の本文は記録に残さず、例外の種類だけ残す
const logReplyFailure = (error: unknown) =>
  logEvent({
    event: "group_reply_failed",
    level: "error",
    route: "/api/groups/:id/messages",
    reason: describeError(error),
  });

const tryTurn = async (deps: TurnDeps, input: Parameters<typeof runGroupTurn>[1]) =>
  runGroupTurn(deps, input).catch((error: unknown) => {
    // 「止める」による打ち切りは失敗ではない
    if (!input.signal?.aborted) logReplyFailure(error);
    return null;
  });

// 1 人分ずつ流す。1 人の失敗は、先に届いた返事と残りの子の番を消さない
const replyEvents = async function* (
  deps: TurnDeps,
  groupId: string,
  body: PostMessage,
  replyCount: number,
  signal: AbortSignal,
): AsyncGenerator<GroupEvent> {
  const failed: string[] = [];
  const replies: Reply[] = [];
  const count = body.speakers?.length ?? replyCount;
  for (let i = 0; i < count && !signal.aborted; i++) {
    const speakerCharacterId = await speakerAt(deps, groupId, body.speakers, i, failed);
    if (!speakerCharacterId) break;
    yield { type: "speaker", characterId: speakerCharacterId };
    const result = await tryTurn(deps, { groupId, speakerCharacterId, mood: body.mood, signal });
    if (result) {
      replies.push(result);
      const { turn, text } = result;
      yield { type: "reply", characterId: speakerCharacterId, turn, text };
    } else {
      failed.push(speakerCharacterId);
      yield { type: "failed", characterId: speakerCharacterId };
    }
  }
  deferProviderResolution(deps.db, deps.providerLookup ?? (async () => null), replies);
};

const regenerateEvents = async function* (
  deps: TurnDeps,
  groupId: string,
  mood: string | undefined,
  signal: AbortSignal,
): AsyncGenerator<GroupEvent> {
  const last = (await listGroupHistory(deps.db, groupId)).at(-1);
  if (!last?.speakerCharacterId) return;
  const characterId = last.speakerCharacterId;
  yield { type: "speaker", characterId };
  try {
    const result = await regenerateGroupReply(deps, { groupId, mood, signal });
    if (!result) throw new Error("empty reply");
    deferProviderResolution(deps.db, deps.providerLookup ?? (async () => null), [result]);
    yield { type: "reply", characterId, turn: result.turn, text: result.text };
  } catch (error) {
    if (signal.aborted) return;
    logReplyFailure(error);
    yield { type: "failed", characterId };
  }
};

// 「止める」で画面が読むのをやめたら、生成も打ち切る
const eventResponse = (
  request: Request,
  run: (signal: AbortSignal) => AsyncGenerator<GroupEvent>,
): Response => {
  const abort = new AbortController();
  const signal = AbortSignal.any([request.signal, abort.signal]);
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (event: GroupEvent) => {
        if (!signal.aborted) controller.enqueue(encoder.encode(encodeGroupEvent(event)));
      };
      for await (const event of run(signal)) send(event);
      send({ type: "done" });
      if (!abort.signal.aborted) controller.close();
    },
    cancel() {
      abort.abort();
    },
  });
  return new Response(stream, { headers: SSE_HEADERS });
};

// 別の返事を見比べて選んだ物を、直前の返事として残す（次の返事の流れが画面とずれないように）
const chooseReply = async (request: Request, db: V2Db, groupId: string): Promise<Response> => {
  const parsed = ChooseReplyBody.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return Response.json({ message: "返事を確認してください。" }, { status: 400 });
  }
  const rejected = rejectMinorInput([parsed.data.content], minorSaveMessage);
  if (rejected) return rejected;
  const last = (await listGroupHistory(db, groupId)).at(-1);
  if (!last?.speakerCharacterId || last.turn !== parsed.data.turn) {
    return Response.json({ message: "直前の返事ではありません。" }, { status: 409 });
  }
  const speaker = await loadGroupCharacter(last.speakerCharacterId);
  if (!speaker) return Response.json({ message: "この子は削除されました。" }, { status: 409 });
  // 選び直した返事がどの生成の物かは残っていないので、前の返事の記録は消す
  await replaceGroupMessage(db, {
    groupId,
    turn: last.turn,
    content: parsed.data.content,
    memory: `${speaker.name}: ${withoutInnerVoice(parsed.data.content)}`,
    voiceMismatch: measureVoiceMismatch(speaker, parsed.data.content),
    generationId: null,
    provider: null,
  });
  return Response.json({ saved: true });
};

const postMessage = async (
  request: Request,
  db: V2Db,
  groupId: string,
  replyCount: number,
): Promise<Response> => {
  const parsed = PostMessageBody.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return Response.json({ message: "発言の本文が要ります。" }, { status: 400 });
  }
  const { content, regenerate, rewindTo, mood } = parsed.data;
  // 保存より前に、断る理由と失敗しうる準備を済ませる。応答が始まれば発言は保存されている
  const rejected = rejectMinorInput([content], minorSaveMessage);
  if (rejected) return rejected;
  // 居る子が 1 人も居ない場は読み返すだけ。発言を残すと返事の来ない行が増えるので、先に数える
  const present = await listPresentMembers({ db, loadCharacter: loadGroupCharacter }, groupId);
  if (present.length === 0) {
    return Response.json({ message: "みんな削除されたグループです。" }, { status: 409 });
  }
  const { env } = await getPlatform();
  const deps = {
    db,
    model: await createGroupModel(),
    loadCharacter: loadGroupCharacter,
    providerLookup: createProviderLookup(env),
  };
  if (regenerate) {
    return eventResponse(request, (signal) => regenerateEvents(deps, groupId, mood, signal));
  }
  let userTurn: number | null = null;
  if (content !== undefined) {
    userTurn = await postUserToGroup(db, { groupId, content, rewindTo });
  }
  return eventResponse(request, async function* (signal) {
    if (userTurn !== null) yield { type: "user", turn: userTurn };
    // 居る子が 1 人の時に数だけ回すと、同じ子が続けて話すので 1 回にする
    const count = present.length === 1 ? 1 : replyCount;
    yield* replyEvents(deps, groupId, parsed.data, count, signal);
  });
};

export const handleGroupMessages = async (request: Request, groupId: string): Promise<Response> => {
  const { env } = await getPlatform();
  const db = createDb(env.DB);
  const group = await readOwnGroup(db, groupId);
  if (!group) return notFound();

  if (request.method === "GET") {
    return Response.json(await loadGroupView(db, groupId, LOCAL_USER_ID, loadGroupMemberName));
  }
  const requestError = crossOriginError(request) ?? crossSiteError(request);
  if (requestError) return requestError;
  if (request.method === "PUT") return chooseReply(request, db, groupId);
  return postMessage(request, db, groupId, group.replyCount);
};
