import { hashMemorySource } from "./memory-extraction-store";

// #354: キャラ単位の解除とアカウント単位の削除のカスケード。
// D1 は外部キーの連鎖削除に頼れない（enforce されない場面がある）ので、
// キャラに紐づく行を、ほかの行から参照されている側を後にする順で明示的に消す。
//
// 件数に依存しない形にするため、id の配列をアプリ側で集めて inArray へ渡す形は
// 取らない。D1 は 1 文あたりの束縛変数が 100 個までで、メッセージが 100 件を
// 超えるキャラは消せなくなる（#198・#199・#201 で経験済み）。すべての文は
// `IN (SELECT ...)` の入れ子でキャラ id 1 つだけを束縛し、件数が増えても
// 変数の数は変わらない。
//
// 削除はキャラ 1 件あたり db.batch の 1 回にまとめる。D1 の batch は原子なので、
// 途中で失敗しても行は半分消えた状態にならず、やり直しが効く。R2 の実体キーは
// 行を消す前に集めて返し、呼び出し側（server）がオブジェクトを消す。
// db 層は D1 だけを触る設計。
type D1PreparedStatement = ReturnType<D1Database["prepare"]>;

export type CascadeMemoryDeleteTarget =
  | { id: string; content: string }
  | { id: string; contentHash: string };

export type CascadeDeletePayload = {
  r2Keys: string[];
  memories: CascadeMemoryDeleteTarget[];
};

export type CharacterCascadeDeleteResult =
  | ({ ok: true } & CascadeDeletePayload)
  | { ok: false; reason: "not-found" | "not-owner" };

export type ConversationCascadeDeleteResult =
  | ({ ok: true } & CascadeDeletePayload)
  | { ok: false; reason: "not-found" | "not-owner" };

// キャラ id だけを束縛する入れ子の副問合せ。削除とキー収集の両方がここにぶら下がる
const CONV_SUB = "SELECT id FROM v2_conversation WHERE character_id = ?";
const MSG_SUB = `SELECT id FROM v2_message WHERE conversation_id IN (${CONV_SUB})`;
const GEN_SUB = `SELECT id FROM v2_generation WHERE conversation_id IN (${CONV_SUB})`;
const MEM_SUB = `SELECT id FROM v2_memory WHERE conversation_id IN (${CONV_SUB})`;
const STORY_SUB = "SELECT id FROM v2_story WHERE character_id = ?";
const DOC_SUB = "SELECT id FROM v2_character_document WHERE character_id = ?";
const LEGACY_CONV_SUB = "SELECT id FROM conversation WHERE character_id = ?";

// `?` の数だけ同じ値を束縛する。副問合せを入れ子にすると同じ `?` が文の中に
// 複数回現れるので、個数を数えて機械的に束縛し、数え間違いを入り込ませない
const bindForEachMark = (d1: D1Database, sql: string, value: string): D1PreparedStatement =>
  bindRepeated(d1, sql, [value]);

// `?` の並びが values の繰り返しになっている文へ束縛する。名義が複数あっても数え間違えない
const bindRepeated = (d1: D1Database, sql: string, values: string[]): D1PreparedStatement => {
  const count = (sql.match(/\?/g) ?? []).length;
  return d1
    .prepare(sql)
    .bind(...Array.from({ length: count }, (_, i) => values[i % values.length]));
};

const bindValues = (d1: D1Database, sql: string, values: string[]): D1PreparedStatement =>
  d1.prepare(sql).bind(...values);

type CollectedMemoryRow = {
  id: string;
  content: string;
  conversation_id?: string;
  needs_cleanup?: number;
};

type MemoryVectorCleanupRow = {
  memory_id: string;
  content_hash: string;
};

const MEMORY_VECTOR_CLEANUP_CHUNK = 20;

// 未索引の記憶だけを残す。索引済みは最初の外部削除で消せ、後から書き戻る経路が無い。
// 未索引は upsert が削除と並走すると後から生えることがあるので、vector id の計算に
// 必要なハッシュだけを台帳へ残す。本文は残さない。
const storeMemoryVectorCleanup = async (
  d1: D1Database,
  rows: CollectedMemoryRow[],
  fallbackConversationId?: string,
): Promise<void> => {
  const pending = rows.filter((row) => Number(row.needs_cleanup ?? 0) === 1);
  if (pending.length === 0) return;
  const createdAt = Date.now();
  const withConversation = pending.flatMap((row) => {
    const conversationId = row.conversation_id ?? fallbackConversationId;
    return conversationId ? [{ row, conversationId }] : [];
  });
  const entries = await Promise.all(
    withConversation.map(async ({ row, conversationId }) => ({
      memoryId: row.id,
      conversationId,
      contentHash: await hashMemorySource(row.content),
    })),
  );
  for (let offset = 0; offset < entries.length; offset += MEMORY_VECTOR_CLEANUP_CHUNK) {
    const chunk = entries.slice(offset, offset + MEMORY_VECTOR_CLEANUP_CHUNK);
    const marks = chunk.map(() => "(?, ?, ?, ?)").join(", ");
    await d1
      .prepare(
        `INSERT OR IGNORE INTO v2_memory_vector_cleanup (memory_id, conversation_id, content_hash, created_at) VALUES ${marks}`,
      )
      .bind(
        ...chunk.flatMap((entry) => [
          entry.memoryId,
          entry.conversationId,
          entry.contentHash,
          createdAt,
        ]),
      )
      .run();
  }
};

const loadMemoryVectorCleanup = async (
  d1: D1Database,
  conversationId: string,
): Promise<MemoryVectorCleanupRow[]> =>
  selectAll<MemoryVectorCleanupRow>(
    bindForEachMark(
      d1,
      "SELECT memory_id, content_hash FROM v2_memory_vector_cleanup WHERE conversation_id = ?",
      conversationId,
    ),
  );

const mergeMemoryCleanupRows = async (
  d1: D1Database,
  conversationId: string,
  memories: { id: string; content: string }[],
): Promise<CascadeMemoryDeleteTarget[]> => {
  const merged: CascadeMemoryDeleteTarget[] = memories.map(({ id, content }) => ({ id, content }));
  const liveIds = new Set(memories.map((memory) => memory.id));
  for (const row of await loadMemoryVectorCleanup(d1, conversationId)) {
    if (!liveIds.has(row.memory_id)) {
      merged.push({ id: row.memory_id, contentHash: row.content_hash });
    }
  }
  return merged;
};

// 自分の作品（ストーリー・章・伏線・クリップ）。キャラを消しても残し、アカウント削除だけで消す
const characterWorkStatements = [
  `DELETE FROM v2_chapter WHERE story_id IN (${STORY_SUB})`,
  `DELETE FROM v2_foreshadow WHERE story_id IN (${STORY_SUB})`,
  `DELETE FROM v2_story WHERE character_id = ?`,
  `DELETE FROM v2_clip WHERE character_id = ?`,
];

// おぼえた好みの会話から写した行は、value に記憶の id を改行で並べている。キャラの欄が
// 無いので、消える記憶の id だけを抜く。手で書いた行は触らない。「元に戻す」の控え（undo:）も
// 同じ形なので、消した物が戻らないよう同じに扱う。
const TALK_PREFERENCE =
  "source = 'talk' AND \"key\" IN ('persona', 'scenes', 'undo:persona', 'undo:scenes')";
const learnedPreferenceStatements = [
  "UPDATE v2_learned_preference SET value = coalesce((" +
    "SELECT group_concat(line.value, char(10)) " +
    `FROM json_each('["' || replace(v2_learned_preference.value, char(10), '","') || '"]') AS line ` +
    `WHERE line.value NOT IN (${MEM_SUB})), '') WHERE ${TALK_PREFERENCE}`,
  `DELETE FROM v2_learned_preference WHERE ${TALK_PREFERENCE} AND value = ''`,
];

// 会話から覚えた呼び名は「名前\n覚え元の発言の id」で持ち、発言が巻き戻されている間だけ隠れる。
// 発言の行が先に消えると巻き戻したと分からなくなり、隠した呼び名が戻るので、消える発言のうち
// 巻き戻した物から覚えた行を先に消す。巻き戻していない発言の呼び名は、会話を消しても残す。
const hiddenCallNameStatement = (messageIds: string) =>
  "DELETE FROM v2_learned_preference " +
  "WHERE source = 'talk' AND \"key\" IN ('callName', 'undo:callName') " +
  "AND instr(value, char(10)) > 0 AND substr(value, instr(value, char(10)) + 1) IN " +
  `(SELECT id FROM v2_message WHERE active = 0 AND id IN (${messageIds}))`;

// 削除する全文の並び。上が先に実行される。参照されている側を後にする順:
// 会話木の葉（chunk・generation・記憶の連結）→ 会話 → キャラ直結 → 版管理 → キャラ本体
const characterDeleteStatements = (
  d1: D1Database,
  characterId: string,
  keepWorks: boolean,
): D1PreparedStatement[] => {
  const sqls = [
    `DELETE FROM v2_chunk WHERE message_id IN (${MSG_SUB})`,
    `DELETE FROM v2_generation_memory WHERE generation_id IN (${GEN_SUB}) OR memory_id IN (${MEM_SUB})`,
    `DELETE FROM v2_memory_source WHERE memory_id IN (${MEM_SUB})`,
    // 記憶と会話の行が在るうちに引く
    ...learnedPreferenceStatements,
    hiddenCallNameStatement(MSG_SUB),
    `DELETE FROM v2_memory_use WHERE conversation_id IN (${CONV_SUB})`,
    `DELETE FROM v2_memory_tombstone WHERE conversation_id IN (${CONV_SUB})`,
    `DELETE FROM v2_foreshadow_unlock WHERE conversation_id IN (${CONV_SUB})`,
    `DELETE FROM v2_message_mark WHERE conversation_id IN (${CONV_SUB})`,
    `DELETE FROM v2_summary WHERE conversation_id IN (${CONV_SUB})`,
    `DELETE FROM v2_ledger WHERE conversation_id IN (${CONV_SUB})`,
    // 画像・動画の生成は message・conversation を参照する子なので、メッセージより先に消す
    `DELETE FROM v2_image_generation WHERE character_id = ?`,
    `DELETE FROM v2_video_generation WHERE character_id = ?`,
    // memory_job は source_message_id で message を参照する子なので、メッセージより先に消す
    `DELETE FROM v2_memory_job WHERE character_id = ?`,
    `DELETE FROM v2_message WHERE conversation_id IN (${CONV_SUB})`,
    `DELETE FROM v2_generation WHERE conversation_id IN (${CONV_SUB})`,
    `DELETE FROM v2_memory WHERE conversation_id IN (${CONV_SUB})`,
    `DELETE FROM v2_character_document_chunk WHERE document_id IN (${DOC_SUB})`,
    `DELETE FROM v2_character_document WHERE character_id = ?`,
    ...(keepWorks ? [] : characterWorkStatements),
    `DELETE FROM v2_lore_entry WHERE character_id = ?`,
    `DELETE FROM v2_character_voice WHERE character_id = ?`,
    `DELETE FROM v2_character_preference WHERE character_id = ?`,
    `DELETE FROM v2_character_keep WHERE character_id = ?`,
    // いつもの子の欄は行ごと消さず、指す子だけを外す
    `UPDATE v2_user_settings SET pinned_character_id = NULL WHERE pinned_character_id = ?`,
    `DELETE FROM v2_character_publish WHERE character_id = ?`,
    `DELETE FROM v2_catalog_like WHERE character_id = ?`,
    `DELETE FROM v2_catalog_comment WHERE character_id = ?`,
    `DELETE FROM v2_group_memory WHERE character_id = ?`,
    `DELETE FROM v2_group_member WHERE character_id = ?`,
    `DELETE FROM v2_conversation WHERE character_id = ?`,
    // v1 の旧会話木。本文を写した付帯行も FK 連鎖に頼らず先に消す。
    `DELETE FROM memory_note WHERE character_id = ?`,
    `DELETE FROM message_feedback WHERE conversation_id IN (${LEGACY_CONV_SUB})`,
    `DELETE FROM conversation_scene_body_fluid WHERE conversation_id IN (${LEGACY_CONV_SUB})`,
    `DELETE FROM conversation_scene_state WHERE conversation_id IN (${LEGACY_CONV_SUB})`,
    `DELETE FROM scene_bookmark WHERE conversation_id IN (${LEGACY_CONV_SUB})`,
    `DELETE FROM conversation_share WHERE conversation_id IN (${LEGACY_CONV_SUB})`,
    `DELETE FROM message WHERE conversation_id IN (${LEGACY_CONV_SUB})`,
    `DELETE FROM conversation WHERE character_id = ?`,
    `DELETE FROM character_revision WHERE character_id = ?`,
    `DELETE FROM character_version WHERE character_id = ?`,
    `DELETE FROM character WHERE id = ?`,
  ];
  return sqls.map((sql) => bindForEachMark(d1, sql, characterId));
};

// 消す会話の範囲。match は会話 id の列の右に続ける条件で、会話 1 件と、ある人の会話の全部を
// 同じ文で扱う。別々に書くと、表を足した時に片方だけ消し残る。
type ConversationScope = { match: string; values: string[] };

const oneConversation = (conversationId: string): ConversationScope => ({
  match: "= ?",
  values: [conversationId],
});

// 名義で引くので、相手が公式キャラでも本人の会話だけに当たり、ほかの利用者の会話には当たらない。
// まだ移していない旧表の会話も本人の会話なので含める。
const conversationsOf = (userIds: string[]): ConversationScope => {
  const marks = userIds.map(() => "?").join(",");
  return {
    match:
      `IN (SELECT id FROM v2_conversation WHERE user_id IN (${marks}) ` +
      `UNION SELECT id FROM conversation WHERE user_id IN (${marks}))`,
    values: userIds,
  };
};

// 削除は会話木の葉から本体へ。story・foreshadow・clip は会話の所有物ではないので残す。
const conversationDeleteStatements = (
  d1: D1Database,
  { match, values }: ConversationScope,
): D1PreparedStatement[] => {
  const msgSub = `SELECT id FROM v2_message WHERE conversation_id ${match}`;
  const genSub = `SELECT id FROM v2_generation WHERE conversation_id ${match}`;
  const memSub = `SELECT id FROM v2_memory WHERE conversation_id ${match}`;
  const sqls = [
    `DELETE FROM v2_chunk WHERE message_id IN (${msgSub})`,
    `DELETE FROM v2_generation_memory WHERE generation_id IN (${genSub}) OR memory_id IN (${memSub})`,
    `DELETE FROM v2_memory_source WHERE memory_id IN (${memSub})`,
    `DELETE FROM v2_memory_use WHERE conversation_id ${match}`,
    `DELETE FROM v2_memory_tombstone WHERE conversation_id ${match}`,
    `DELETE FROM v2_foreshadow_unlock WHERE conversation_id ${match}`,
    `DELETE FROM v2_message_mark WHERE conversation_id ${match}`,
    `DELETE FROM v2_summary WHERE conversation_id ${match}`,
    `DELETE FROM v2_ledger WHERE conversation_id ${match}`,
    `DELETE FROM v2_image_generation WHERE conversation_id ${match}`,
    `DELETE FROM v2_video_generation WHERE conversation_id ${match}`,
    `DELETE FROM v2_memory_job WHERE conversation_id ${match}`,
    hiddenCallNameStatement(msgSub),
    `DELETE FROM v2_message WHERE conversation_id ${match}`,
    `DELETE FROM v2_generation WHERE conversation_id ${match}`,
    `DELETE FROM v2_memory WHERE conversation_id ${match}`,
    // 移行済み会話の旧表は監査用に残る設計だが、利用者がその会話を消した時まで
    // 原本の本文を残すと削除にならない。台帳 v2_legacy_import だけは残し、
    // 同じ id の旧本文・旧会話と、本文を写した旧い付帯行は消す。D1 の FK 連鎖に
    // 頼らず明示するのは、enforce されない場面があるため。
    `DELETE FROM memory_note WHERE source_message_id IN (SELECT id FROM message WHERE conversation_id ${match})`,
    `DELETE FROM message_feedback WHERE conversation_id ${match}`,
    `DELETE FROM conversation_scene_body_fluid WHERE conversation_id ${match}`,
    `DELETE FROM conversation_scene_state WHERE conversation_id ${match}`,
    `DELETE FROM scene_bookmark WHERE conversation_id ${match}`,
    `DELETE FROM conversation_share WHERE conversation_id ${match}`,
    `DELETE FROM message WHERE conversation_id ${match}`,
    `DELETE FROM conversation WHERE id ${match}`,
    `DELETE FROM v2_conversation WHERE id ${match}`,
  ];
  return sqls.map((sql) => bindRepeated(d1, sql, values));
};

const collectConversationR2Keys = async (
  d1: D1Database,
  { match, values }: ConversationScope,
): Promise<string[]> => {
  const keys: string[] = [];
  const messageRows = await selectAll<{ image_key: string | null }>(
    bindRepeated(d1, `SELECT image_key FROM v2_message WHERE conversation_id ${match}`, values),
  );
  for (const row of messageRows) pushIf(keys, row.image_key);
  const legacyRows = await selectAll<{ image_key: string | null }>(
    bindRepeated(d1, `SELECT image_key FROM message WHERE conversation_id ${match}`, values),
  );
  for (const row of legacyRows) pushIf(keys, row.image_key);
  const imageRows = await selectAll<{ image_key: string | null }>(
    bindRepeated(
      d1,
      `SELECT image_key FROM v2_image_generation WHERE conversation_id ${match}`,
      values,
    ),
  );
  for (const row of imageRows) pushIf(keys, row.image_key);
  const videoRows = await selectAll<{ video_key: string | null }>(
    bindRepeated(
      d1,
      `SELECT video_key FROM v2_video_generation WHERE conversation_id ${match}`,
      values,
    ),
  );
  for (const row of videoRows) pushIf(keys, row.video_key);
  const reservationRows = await selectAll<{ object_key: string }>(
    bindRepeated(
      d1,
      `SELECT object_key FROM v2_r2_object_reservation WHERE conversation_id ${match}`,
      values,
    ),
  );
  for (const row of reservationRows) pushIf(keys, row.object_key);
  return [...new Set(keys)];
};

// 会話 1 件を D1 から原子的に消す。Vectorize の id 計算に本文が要るので、
// 記憶行も R2 キーと同じく削除前に集める。beforeDelete は R2・Vectorize の実体を
// 消す仕掛けで、失敗した時は D1 の batch へ進まない。D1 が残れば同じ鍵を再収集して
// やり直せる。墓標は鍵を集める前に置く。生成の完了が収集と削除の隙間へ割り込むと、
// D1 の行だけ消えて R2 の実体が残るため。
export const deleteConversationCascade = async (
  d1: D1Database,
  conversationId: string,
  characterId: string,
  userId: string,
  beforeDelete?: (payload: CascadeDeletePayload) => Promise<void>,
): Promise<ConversationCascadeDeleteResult> => {
  const conversation = await d1
    .prepare("SELECT id, user_id, character_id FROM v2_conversation WHERE id = ?")
    .bind(conversationId)
    .first<{ id: string; user_id: string; character_id: string }>();
  if (!conversation) {
    const tombstone = await d1
      .prepare("SELECT id FROM v2_conversation_tombstone WHERE id = ?")
      .bind(conversationId)
      .first<{ id: string }>();
    if (!tombstone) return { ok: false, reason: "not-found" };
    // D1 は消えたあとも、途中生成を追う予約行は残す。やり直しではその行から
    // 遅れてできた R2 の実体を回収する。所有の確認は API 側が部屋の墓標で済ませる。
    const r2Keys = await collectConversationR2Keys(d1, oneConversation(conversationId));
    const memories = (await loadMemoryVectorCleanup(d1, conversationId)).map((row) => ({
      id: row.memory_id,
      contentHash: row.content_hash,
    }));
    const payload = { r2Keys, memories };
    if (beforeDelete) await beforeDelete(payload);
    return { ok: true, ...payload };
  }
  if (conversation.character_id !== characterId || conversation.user_id !== userId) {
    return { ok: false, reason: "not-owner" };
  }

  await d1
    .prepare("INSERT OR IGNORE INTO v2_conversation_tombstone (id, created_at) VALUES (?, ?)")
    .bind(conversationId, Date.now())
    .run();

  const memoryRows = await selectAll<CollectedMemoryRow>(
    bindForEachMark(
      d1,
      "SELECT id, content, embedding IS NULL AS needs_cleanup FROM v2_memory WHERE conversation_id = ?",
      conversationId,
    ),
  );
  await storeMemoryVectorCleanup(d1, memoryRows, conversationId);
  const r2Keys = await collectConversationR2Keys(d1, oneConversation(conversationId));
  const payload = {
    r2Keys,
    memories: await mergeMemoryCleanupRows(d1, conversationId, memoryRows),
  };
  try {
    if (beforeDelete) await beforeDelete(payload);
  } catch (error) {
    // 外部削除で止まった時は会話が残るので、墓標だけ残して書込を塞がない。
    // retry は同じ DELETE で墓標を立て直す。
    await d1
      .prepare("DELETE FROM v2_conversation_tombstone WHERE id = ?")
      .bind(conversationId)
      .run();
    throw error;
  }
  await d1.batch(conversationDeleteStatements(d1, oneConversation(conversationId)));
  return { ok: true, ...payload };
};

const pushIf = (keys: string[], ...candidates: (string | null | undefined)[]): void => {
  for (const key of candidates) if (key) keys.push(key);
};

const parseComicKeys = (comicKeys: string | null): string[] => {
  if (!comicKeys) return [];
  try {
    return (JSON.parse(comicKeys) as unknown[]).filter(
      (key): key is string => typeof key === "string",
    );
  } catch {
    // 壊れた JSON で消し残しを出すより、消せるものを優先する
    return [];
  }
};

const selectAll = async <T>(statement: D1PreparedStatement): Promise<T[]> => {
  const result = await statement.all<T>();
  return result.results ?? [];
};

// クリップと章の実体キー。`where` は束縛する値の並びをそのまま使う条件
const collectWorkR2Keys = async (
  d1: D1Database,
  where: { clip: string; story: string },
  values: string[],
): Promise<string[]> => {
  const keys: string[] = [];
  const clipRows = await selectAll<{ video_key: string | null }>(
    bindValues(d1, `SELECT video_key FROM v2_clip WHERE ${where.clip}`, values),
  );
  for (const row of clipRows) pushIf(keys, row.video_key);
  const chapterRows = await selectAll<{
    image_key: string | null;
    comic_keys: string | null;
    video_key: string | null;
  }>(
    bindValues(
      d1,
      `SELECT image_key, comic_keys, video_key FROM v2_chapter WHERE story_id IN (SELECT id FROM v2_story WHERE ${where.story})`,
      values,
    ),
  );
  for (const row of chapterRows) {
    pushIf(keys, row.image_key, row.video_key, ...parseComicKeys(row.comic_keys));
  }
  return keys;
};

// R2 の実体キーを行の削除より先に全部集める。どの SELECT もキャラ id だけを束縛する。
// 残す作品（クリップ・章）の実体はここでは集めない
const collectR2Keys = async (d1: D1Database, characterId: string): Promise<string[]> => {
  const keys: string[] = [];
  const messageRows = await selectAll<{ image_key: string | null }>(
    bindForEachMark(
      d1,
      `SELECT image_key FROM v2_message WHERE conversation_id IN (${CONV_SUB})`,
      characterId,
    ),
  );
  for (const row of messageRows) pushIf(keys, row.image_key);
  const imageRows = await selectAll<{ image_key: string | null }>(
    bindForEachMark(
      d1,
      "SELECT image_key FROM v2_image_generation WHERE character_id = ?",
      characterId,
    ),
  );
  for (const row of imageRows) pushIf(keys, row.image_key);
  const videoRows = await selectAll<{ video_key: string | null }>(
    bindForEachMark(
      d1,
      "SELECT video_key FROM v2_video_generation WHERE character_id = ?",
      characterId,
    ),
  );
  for (const row of videoRows) pushIf(keys, row.video_key);
  const reservationRows = await selectAll<{ object_key: string }>(
    bindForEachMark(
      d1,
      `SELECT object_key FROM v2_r2_object_reservation WHERE conversation_id IN (${CONV_SUB})`,
      characterId,
    ),
  );
  for (const row of reservationRows) pushIf(keys, row.object_key);
  const docRows = await selectAll<{ r2_key: string | null }>(
    bindForEachMark(
      d1,
      "SELECT r2_key FROM v2_character_document WHERE character_id = ?",
      characterId,
    ),
  );
  for (const row of docRows) pushIf(keys, row.r2_key);
  const legacyRows = await selectAll<{ image_key: string | null }>(
    bindForEachMark(
      d1,
      `SELECT image_key FROM message WHERE conversation_id IN (${LEGACY_CONV_SUB})`,
      characterId,
    ),
  );
  for (const row of legacyRows) pushIf(keys, row.image_key);
  return [...new Set(keys)];
};

const collectCharacterMemoryRows = async (
  d1: D1Database,
  characterId: string,
): Promise<CollectedMemoryRow[]> =>
  selectAll<CollectedMemoryRow>(
    bindForEachMark(
      d1,
      `SELECT id, content, conversation_id, embedding IS NULL AS needs_cleanup FROM v2_memory WHERE conversation_id IN (${CONV_SUB})`,
      characterId,
    ),
  );

// キャラに紐づく行を全部消す。会話・記憶・画像はもちろん、版管理・カタログ・
// グループの所属など片付けられるものは全部片付ける。残すもの:
// - グループの会話そのもの（他のキャラとの共有の履歴なので、キャラの解除で消えない）
// - ストーリー・章・伏線・クリップ（keepWorks=false のアカウント削除では消す）
// - v2_legacy_import の台帳（スキーマに「消す側も台帳は残す約束」と明記されている）
// - アカウントの設定などキャラに紐づかないもの
//
// 削除は db.batch 1 回で原子的に行う。beforeDelete は R2・Vectorize の実体を消す
// 仕掛けで、失敗した時は batch へ進まない。D1 が残れば同じ鍵と記憶本文を再収集して
// やり直せる。
export const deleteCharacterCascade = async (
  d1: D1Database,
  characterId: string,
  userId: string,
  beforeDelete?: (payload: CascadeDeletePayload) => Promise<void>,
  { keepWorks = true }: { keepWorks?: boolean } = {},
): Promise<CharacterCascadeDeleteResult> => {
  const character = await d1
    .prepare("SELECT id, user_id FROM character WHERE id = ?")
    .bind(characterId)
    .first<{ id: string; user_id: string }>();
  if (!character) return { ok: false, reason: "not-found" };
  if (character.user_id !== userId) return { ok: false, reason: "not-owner" };

  // 会話ごとの墓標を先に置き、収集中に完了した生成が会話へ戻る隙間を塞ぐ。
  await d1
    .prepare(
      "INSERT OR IGNORE INTO v2_conversation_tombstone (id, created_at) " +
        "SELECT id, ? FROM v2_conversation WHERE character_id = ?",
    )
    .bind(Date.now(), characterId)
    .run();

  const r2Keys = await collectR2Keys(d1, characterId);
  if (!keepWorks) {
    const where = { clip: "character_id = ?", story: "character_id = ?" };
    r2Keys.push(...(await collectWorkR2Keys(d1, where, [characterId])));
  }
  const memoryRows = await collectCharacterMemoryRows(d1, characterId);
  await storeMemoryVectorCleanup(d1, memoryRows);
  const payload = {
    r2Keys,
    memories: memoryRows.map(({ id, content }) => ({ id, content })),
  };
  try {
    if (beforeDelete) await beforeDelete(payload);
  } catch (error) {
    // 会話削除と同じく、外部削除で止まった時は残った会話へ書ける状態へ戻す。
    await d1
      .prepare(
        "DELETE FROM v2_conversation_tombstone WHERE id IN (SELECT id FROM v2_conversation WHERE character_id = ?)",
      )
      .bind(characterId)
      .run();
    throw error;
  }
  await d1.batch(characterDeleteStatements(d1, characterId, keepWorks));
  return { ok: true, ...payload };
};

// 外部の削除は 1 回に渡す件数を抑える。Vectorize は 1 回で消せる id の数に上限がある
const EXTERNAL_DELETE_CHUNK = 100;

const deleteExternalInChunks = async (
  { r2Keys, memories }: CascadeDeletePayload,
  beforeDelete?: (payload: CascadeDeletePayload) => Promise<void>,
): Promise<void> => {
  if (!beforeDelete) return;
  const total = Math.max(r2Keys.length, memories.length);
  for (let offset = 0; offset < total; offset += EXTERNAL_DELETE_CHUNK) {
    const end = offset + EXTERNAL_DELETE_CHUNK;
    await beforeDelete({
      r2Keys: r2Keys.slice(offset, end),
      memories: memories.slice(offset, end),
    });
  }
};

// 本人の名義の会話に残る R2 と Vectorize の実体を消す。行は呼び出し側が最後の batch で消す。
// 自分のキャラとの会話はキャラと一緒に消えているので、残るのは公式キャラなどとの会話。
const deleteOwnConversationCopies = async (
  d1: D1Database,
  userIds: string[],
  beforeDelete?: (payload: CascadeDeletePayload) => Promise<void>,
): Promise<CascadeDeletePayload> => {
  const ownedBy = `FROM v2_conversation WHERE user_id IN (${userIds.map(() => "?").join(",")})`;
  // 会話 1 件の削除と同じく、集めている間に終わった生成が会話へ書き戻る隙間を先に塞ぐ
  await d1
    .prepare(
      `INSERT OR IGNORE INTO v2_conversation_tombstone (id, created_at) SELECT id, ? ${ownedBy}`,
    )
    .bind(Date.now(), ...userIds)
    .run();
  const scope = conversationsOf(userIds);
  const memoryRows = await selectAll<CollectedMemoryRow>(
    bindRepeated(
      d1,
      `SELECT id, content, conversation_id, embedding IS NULL AS needs_cleanup FROM v2_memory WHERE conversation_id ${scope.match}`,
      scope.values,
    ),
  );
  await storeMemoryVectorCleanup(d1, memoryRows);
  const payload = {
    r2Keys: await collectConversationR2Keys(d1, scope),
    memories: memoryRows.map(({ id, content }) => ({ id, content })),
  };
  try {
    await deleteExternalInChunks(payload, beforeDelete);
  } catch (error) {
    // 会話は残るので、墓標だけ残して書き込みを塞がない
    await bindValues(
      d1,
      `DELETE FROM v2_conversation_tombstone WHERE id IN (SELECT id ${ownedBy})`,
      userIds,
    ).run();
    throw error;
  }
  return payload;
};

// アカウント単位の削除。userIds には本人の名義の全部（local と旧名義）を渡す。
// 旧名義のキャラもマイ画面に本人の物として並ぶ以上、消えずに残ると
// 「アカウント削除後に再ログインしても残らない」を満たさない。
export const deleteAccountCascade = async (
  d1: D1Database,
  userIds: string[],
  beforeDelete?: (payload: CascadeDeletePayload) => Promise<void>,
): Promise<CascadeDeletePayload> => {
  if (!userIds.length) return { r2Keys: [], memories: [] };
  const marks = userIds.map(() => "?").join(",");

  const characterRows = await selectAll<{ id: string }>(
    // 公式キャラは取り込んだ時の名義のまま残り、それが本人の旧名義に入る事がある。
    // みんなの物なので、名義が当たっても消さない
    bindValues(
      d1,
      `SELECT id FROM character WHERE user_id IN (${marks}) AND is_official = 0`,
      userIds,
    ),
  );

  const r2Keys: string[] = [];
  const memories: CascadeMemoryDeleteTarget[] = [];
  for (const row of characterRows) {
    // 名義ごとにオーナー判定が変わるので、行の user_id をそのまま渡す
    const owner = await d1
      .prepare("SELECT user_id FROM character WHERE id = ?")
      .bind(row.id)
      .first<{ user_id: string }>();
    if (!owner) continue;
    const result = await deleteCharacterCascade(d1, row.id, owner.user_id, beforeDelete, {
      keepWorks: false,
    });
    if (result.ok) {
      r2Keys.push(...result.r2Keys);
      memories.push(...result.memories);
    }
  }

  // 先に消したキャラの作品はキャラの行から辿れないので、名義で集めて消す
  const where = { clip: `user_id IN (${marks})`, story: `user_id IN (${marks})` };
  const workKeys = await collectWorkR2Keys(d1, where, userIds);
  if (beforeDelete && workKeys.length > 0) await beforeDelete({ r2Keys: workKeys, memories: [] });
  r2Keys.push(...workKeys);

  const conversationCopies = await deleteOwnConversationCopies(d1, userIds, beforeDelete);
  r2Keys.push(...conversationCopies.r2Keys);
  memories.push(...conversationCopies.memories);

  // ユーザーに直接紐づく行を消す。グループの中身（所属・発言・記憶）は
  // FK の連鎖に頼らず、グループ本体より先に明示的に消す
  const groupSub = `SELECT id FROM v2_group WHERE user_id IN (${marks})`;
  const storySub = `SELECT id FROM v2_story WHERE user_id IN (${marks})`;
  const perUserSqls = [
    `DELETE FROM v2_chapter WHERE story_id IN (${storySub})`,
    `DELETE FROM v2_foreshadow WHERE story_id IN (${storySub})`,
    `DELETE FROM v2_story WHERE user_id IN (${marks})`,
    `DELETE FROM v2_clip WHERE user_id IN (${marks})`,
    `DELETE FROM v2_group_message WHERE group_id IN (${groupSub})`,
    `DELETE FROM v2_group_memory WHERE group_id IN (${groupSub})`,
    `DELETE FROM v2_group_member WHERE group_id IN (${groupSub})`,
    `DELETE FROM v2_group WHERE user_id IN (${marks})`,
    `DELETE FROM v2_user_settings WHERE user_id IN (${marks})`,
    `DELETE FROM v2_learned_preference WHERE user_id IN (${marks})`,
    `DELETE FROM v2_push_subscription WHERE user_id IN (${marks})`,
    `DELETE FROM v2_follow WHERE user_id IN (${marks})`,
    `DELETE FROM v2_board_post WHERE user_id IN (${marks})`,
    `DELETE FROM v2_character_preference WHERE user_id IN (${marks})`,
    `DELETE FROM v2_character_keep WHERE user_id IN (${marks})`,
    // 出どころの発言を持たない旧記憶は、会話からは辿れない
    `DELETE FROM memory_note WHERE user_id IN (${marks})`,
  ];
  // 会話と好みととっておくを 1 回の batch で消す。別々に消すと、その間に終わった抽出や札の
  // 集計が、残っている会話やとっておくを見て好みの行を書き戻す
  await d1.batch([
    ...conversationDeleteStatements(d1, conversationsOf(userIds)),
    ...perUserSqls.map((sql) => bindRepeated(d1, sql, userIds)),
  ]);

  return { r2Keys: [...new Set(r2Keys)], memories };
};
