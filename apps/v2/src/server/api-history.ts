// GET /api/history — 履歴の一覧（会話とグループ）。?q= を付けると本文の中を探す（板 History）。
import { createDb, deadTurnExclusionText, listConversations, listGroupContinuations } from "@v2/db";
import { z } from "zod";

import { conversationDisplayTitle } from "../lib/conversation-meta";
import { HISTORY_QUERY_MAX } from "../lib/history-limit";
import { presentMembers } from "../lib/group-face";
import { messageLayers, RESPONSE_TAGS } from "../lib/message-layers";

import { crossSiteError } from "./cross-origin";
import { LOCAL_USER_ID } from "./identity";
import { getPlatform } from "./platform";

export type HistoryFace = { id: string; name: string; avatar: string | null };

export type HistoryItem = {
  kind: "chat" | "group";
  id: string;
  // 会話の相手。グループは null
  characterId: string | null;
  faces: HistoryFace[];
  // 話し相手の名前。グループの全員が削除されていれば ""
  names: string;
  title: string;
  // 保存されている名前（名付けていなければ ""）。名前を変えるシートと「元に戻す」に使う
  storedTitle: string;
  updatedAt: number;
  lastMessage: string | null;
};

export type HistoryHit = {
  item: HistoryItem;
  before: string;
  match: string;
  after: string;
};

const HIT_LIMIT = 50;
const SNIPPET_LEAD = 12;
const SNIPPET_TAIL = 40;

// 名前は持ち主の一覧に絞らない。話した会話は全部出して、全消しで消える物と揃える
const listFaces = async (db: D1Database): Promise<Map<string, HistoryFace>> => {
  const { results } = await db
    .prepare(
      "SELECT id, name, avatar FROM character WHERE id IN " +
        "(SELECT character_id FROM v2_conversation WHERE user_id = ?1) OR id IN " +
        "(SELECT m.character_id FROM v2_group_member m " +
        "JOIN v2_group g ON g.id = m.group_id WHERE g.user_id = ?1)",
    )
    .bind(LOCAL_USER_ID)
    .all<HistoryFace>();
  return new Map((results ?? []).map((face) => [face.id, face]));
};

// 本文は <action> などの札つきで保存されるので、画面に出す前に外す
const plainText = (content: string, dialogueFirst: boolean): string => {
  const layers = messageLayers(content, false);
  const dialogue = dialogueFirst ? layers.filter((layer) => layer.kind === "dialogue") : [];
  return (dialogue.length > 0 ? dialogue : layers)
    .map((layer) => layer.text.trim())
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
};

const listItems = async (d1: D1Database): Promise<HistoryItem[]> => {
  const db = createDb(d1);
  const [faces, conversations, groups] = await Promise.all([
    listFaces(d1),
    listConversations(db, LOCAL_USER_ID),
    listGroupContinuations(db, LOCAL_USER_ID),
  ]);
  const preview = (content: string | null) => (content ? plainText(content, true) || null : null);
  const chats = conversations.map((row): HistoryItem => {
    const face = faces.get(row.characterId);
    const name = face?.name ?? "削除された子";
    return {
      kind: "chat",
      id: row.id,
      characterId: row.characterId,
      faces: face ? [face] : [],
      names: name,
      title: conversationDisplayTitle(row.title, name, row.createdAt),
      storedTitle: row.title,
      updatedAt: row.updatedAt,
      lastMessage: preview(row.lastMessage),
    };
  });
  const rooms = groups.map((row): HistoryItem => {
    const members = presentMembers(row.memberIds, faces);
    return {
      kind: "group",
      id: row.id,
      characterId: null,
      faces: members,
      names: members.map((member) => member.name).join("・"),
      title: row.title,
      storedTitle: row.title,
      updatedAt: row.updatedAt,
      lastMessage: preview(row.lastMessage),
    };
  });
  return [...chats, ...rooms].sort((a, b) => b.updatedAt - a.updatedAt);
};

type MatchRow = { id: string; content: string; at: number };

// 検索を制御の札の名前へ当てない。札だけの当たりが新しい方の枠を使い切ると、
// その後ろにある本当の当たりまで落ちる
const visibleContentSql = (column: string) =>
  RESPONSE_TAGS.reduce(
    (expression, tag) => `replace(replace(${expression}, '<${tag}>', ''), '</${tag}>', '')`,
    column,
  );

// 1 会話につき新しい方から数件だけ取る（1 会話 1 件の抜き書きに足りるように）。
// LIKE は D1 の上限（50 バイト）で日本語 17 字から落ちるので instr を使う
const matchSql = (table: string, key: string, owner: string, extra: string) =>
  `SELECT id, content, at FROM (SELECT m.${key} AS id, m.content AS content, m.created_at AS at, ` +
  `row_number() OVER (PARTITION BY m.${key} ORDER BY m.turn DESC) AS n FROM ${table} m ` +
  `JOIN ${owner} o ON o.id = m.${key} WHERE o.user_id = ?1 ${extra} ` +
  `AND instr(lower(${visibleContentSql("m.content")}), lower(?2)) > 0) WHERE n <= 5 ORDER BY at DESC`;

const searchBody = async (d1: D1Database, query: string): Promise<HistoryHit[]> => {
  const statements = [
    matchSql(
      "v2_message",
      "conversation_id",
      "v2_conversation",
      `AND m.active = 1 AND ${deadTurnExclusionText("m")}`,
    ),
    matchSql("v2_group_message", "group_id", "v2_group", ""),
  ].map((sql) => d1.prepare(sql).bind(LOCAL_USER_ID, query));
  const [items, chat, group] = await Promise.all([
    listItems(d1),
    statements[0].all<MatchRow>(),
    statements[1].all<MatchRow>(),
  ]);
  const rows = [
    ...(chat.results ?? []).map((row) => ({ ...row, key: `chat:${row.id}` })),
    ...(group.results ?? []).map((row) => ({ ...row, key: `group:${row.id}` })),
  ].sort((a, b) => b.at - a.at);
  return pickHits(items, rows, query);
};

const snippet = (item: HistoryItem, content: string, query: string): HistoryHit | null => {
  const text = plainText(content, false);
  const index = text.toLowerCase().indexOf(query.toLowerCase());
  if (index < 0) return null;
  const end = index + query.length;
  const start = index > SNIPPET_LEAD ? index - SNIPPET_LEAD : 0;
  return {
    item,
    before: `${start > 0 ? "…" : ""}${text.slice(start, index)}`,
    match: text.slice(index, end),
    after: `${text.slice(end, end + SNIPPET_TAIL)}${text.length > end + SNIPPET_TAIL ? "…" : ""}`,
  };
};

// 新しい順の当たりから、1 会話 1 件だけ抜き書きにする
const pickHits = (
  items: HistoryItem[],
  rows: (MatchRow & { key: string })[],
  query: string,
): HistoryHit[] => {
  const byKey = new Map(items.map((item) => [`${item.kind}:${item.id}`, item]));
  const hits = new Map<string, HistoryHit>();
  for (const row of rows) {
    const item = byKey.get(row.key);
    if (!item || hits.has(row.key)) continue;
    const hit = snippet(item, row.content, query);
    if (hit) hits.set(row.key, hit);
  }
  return [...hits.values()].slice(0, HIT_LIMIT);
};

const querySchema = z.string().trim().min(1).max(HISTORY_QUERY_MAX);

const privateJson = (body: unknown, status = 200): Response =>
  Response.json(body, { status, headers: { "cache-control": "private, no-store" } });

export const handleHistoryRequest = async (request: Request): Promise<Response> => {
  const requestError = crossSiteError(request);
  if (requestError) return requestError;
  const raw = new URL(request.url).searchParams.get("q");
  const query = raw === null ? null : querySchema.safeParse(raw);
  if (query && !query.success) return privateJson({ message: "入力を確かめてください。" }, 400);
  const { env } = await getPlatform();
  return query
    ? privateJson({ hits: await searchBody(env.DB, query.data) })
    : privateJson({ items: await listItems(env.DB) });
};
