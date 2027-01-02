// RIT-202: 会話の枝分かれ。同じ (conversation, turn, role) の代替系列を branch_no で
// 持ち、active=1 の1本だけが表示・履歴対象。行は消さん（記憶の出処が cascade で消える
// のを防ぐため）。張り替えは 1 batch でやるので途中で2本 active にはならん。
import { and, asc, eq, sql } from "drizzle-orm";
import { invalidateSummariesFromStatement } from "./summary-store";
import { v2ConversationTable, v2LedgerTable, v2MessageTable } from "./v2-schema";
import type { V2Db } from "./client";

export type MessageRole = "user" | "assistant";

export type BranchSibling = {
  id: string;
  branchNo: number;
  active: boolean;
  content: string;
  createdAt: number;
};

// 表示中の発言より前に作った返事は、書き直す前や戻す前の発言への返事なので数えない。
// 表示中の返事は、書き直した後の再生成が失敗すると古いまま残るので常に数える。
// 発言の無い turn（挨拶・画像）は絞らない。
const answersShownUser = (conversationId: string, turn: number) => sql`(
  ${v2MessageTable.active} = 1 or ${v2MessageTable.createdAt} >= coalesce((
    select u.created_at from v2_message u
    where u.conversation_id = ${conversationId} and u.turn = ${turn}
      and u.role = 'user' and u.active = 1
  ), 0)
)`;

// 同じ (turn, role) の代替系列を branch_no 順で返す。UI の「◀ 2/3 ▶」表示用。
export const listBranchSiblings = async (
  db: V2Db,
  conversationId: string,
  turn: number,
  role: MessageRole,
): Promise<BranchSibling[]> => {
  const rows = await db
    .select({
      id: v2MessageTable.id,
      branchNo: v2MessageTable.branchNo,
      active: v2MessageTable.active,
      content: v2MessageTable.content,
      createdAt: v2MessageTable.createdAt,
    })
    .from(v2MessageTable)
    .where(
      and(
        eq(v2MessageTable.conversationId, conversationId),
        eq(v2MessageTable.turn, turn),
        eq(v2MessageTable.role, role),
        role === "assistant" ? answersShownUser(conversationId, turn) : undefined,
      ),
    )
    .orderBy(asc(v2MessageTable.branchNo));
  return rows.map((row) => ({ ...row, active: row.active === 1 }));
};

// 指定メッセージの所属グループを返す（id から conversation/turn/role を引く）。
const branchGroupOf = async (db: V2Db, messageId: string) => {
  const [row] = await db
    .select({
      conversationId: v2MessageTable.conversationId,
      turn: v2MessageTable.turn,
      role: v2MessageTable.role,
      active: v2MessageTable.active,
    })
    .from(v2MessageTable)
    .where(eq(v2MessageTable.id, messageId));
  return row ?? null;
};

// active を別の系列へ張り替える（進む/戻るの枝切替）。指定の会話に対象行が無ければ not-found。
// 代替系列が無い（自分だけの）グループでも同じ行へ張り直すだけなので無害。
export const activateBranch = async (
  db: V2Db,
  conversationId: string,
  messageId: string,
): Promise<"ok" | "not-found"> => {
  const group = await branchGroupOf(db, messageId);
  // 呼び出し側は会話の持ち主しか確かめていないので、別の会話の行はここで弾く。
  if (!group || group.conversationId !== conversationId) return "not-found";
  // 対象がすでに active なら履歴は変わらん。操作の再送で要約まで消えるのを防ぐ。
  if (group.active === 1) return "ok";
  const sameGroup = and(
    eq(v2MessageTable.conversationId, group.conversationId),
    eq(v2MessageTable.turn, group.turn),
    eq(v2MessageTable.role, group.role),
  );
  await db.batch([
    db.update(v2MessageTable).set({ active: 0 }).where(sameGroup),
    db.update(v2MessageTable).set({ active: 1 }).where(eq(v2MessageTable.id, messageId)),
    // 枝が替わったターンを覆う要約は新しい本文と合わん。saveTurn の置き換えと
    // 同じく、そのターン以降を覆う要約を同じ batch で無効にする（FR-7）。
    invalidateSummariesFromStatement(db, group.conversationId, group.turn),
  ]);
  return "ok";
};

// 戻した位置は会話の行に持つ。画面だけが覚えると、開き直した後に二度と進められない。
const setRewoundFrom = (db: V2Db, conversationId: string, fromTurn: number | null) =>
  db
    .update(v2ConversationTable)
    .set({ rewoundFrom: fromTurn })
    .where(eq(v2ConversationTable.id, conversationId));

// 戻した時に表示していた行の印。枝番号の大小では、利用者がどれを見ていたかが分からん。
// 1 以外は非表示なので、読み手は active = 1 だけを見る。
const REWOUND = 2;

// 同じ (turn, role) に指定の active を持つ行がある、という条件。
const groupHas = (active: number) => sql`exists (
  select 1 from v2_message g
  where g.conversation_id = ${v2MessageTable.conversationId}
    and g.turn = ${v2MessageTable.turn}
    and g.role = ${v2MessageTable.role}
    and g.active = ${active}
)`;

// 続ける道が無くなった時に印を外す。残すと、次に戻して続けた時に前の世界の行まで起きる。
export const dropRewoundMarks = (db: V2Db, conversationId: string) =>
  db
    .update(v2MessageTable)
    .set({ active: 0 })
    .where(
      and(eq(v2MessageTable.conversationId, conversationId), eq(v2MessageTable.active, REWOUND)),
    );

export const clearRewoundFrom = async (db: V2Db, conversationId: string): Promise<void> => {
  await db.batch([dropRewoundMarks(db, conversationId), setRewoundFrom(db, conversationId, null)]);
};

// turn 以降の表示メッセージを全部眠らせる（戻る＝以降を削除）。行は残し、
// 表示していた行には印を付けて、進む（restoreFromTurn）でその行を起こせるようにする。
export const truncateFromTurn = async (
  db: V2Db,
  conversationId: string,
  fromTurn: number,
): Promise<void> => {
  const later = and(
    eq(v2MessageTable.conversationId, conversationId),
    sql`${v2MessageTable.turn} >= ${fromTurn}`,
  );
  await db.batch([
    // 戻している間に表示へ入った行がある組は、そちらを覚え直す。
    // それ以外の印は残すので、戻しを重ねても最初の分まで続けられる。
    db
      .update(v2MessageTable)
      .set({ active: 0 })
      .where(and(later, eq(v2MessageTable.active, REWOUND), groupHas(1))),
    db
      .update(v2MessageTable)
      .set({ active: REWOUND })
      .where(and(later, eq(v2MessageTable.active, 1))),
    invalidateSummariesFromStatement(db, conversationId, fromTurn),
    setRewoundFrom(db, conversationId, fromTurn),
  ]);
};

// truncateFromTurn の逆向き。戻した時に表示していた行を起こす。
export const restoreFromTurn = async (
  db: V2Db,
  conversationId: string,
  fromTurn: number,
): Promise<void> => {
  const later = and(
    eq(v2MessageTable.conversationId, conversationId),
    sql`${v2MessageTable.turn} >= ${fromTurn}`,
  );
  await db.batch([
    // 戻している間に作った画像などが同じ組に居ると、一意索引に当たるので先に眠らせる。
    db
      .update(v2MessageTable)
      .set({ active: 0 })
      .where(and(later, eq(v2MessageTable.active, 1), groupHas(REWOUND))),
    db
      .update(v2MessageTable)
      .set({ active: 1 })
      .where(and(later, eq(v2MessageTable.active, REWOUND))),
    invalidateSummariesFromStatement(db, conversationId, fromTurn),
    setRewoundFrom(db, conversationId, null),
  ]);
};

// 画像など返事だけの行を置く turn。戻して眠った行の番号に重ねると、
// 続けた時にどちらかが表示から消えるので、眠った行も数える。
export const nextFreeTurn = async (db: V2Db, conversationId: string): Promise<number> => {
  const [row] = await db
    .select({ maxTurn: sql<number>`coalesce(max(${v2MessageTable.turn}), 0)` })
    .from(v2MessageTable)
    .where(eq(v2MessageTable.conversationId, conversationId));
  return (row?.maxTurn ?? 0) + 1;
};

// 次の branch_no を出す。新しい代替系列は常に末尾へ足す。
const nextBranchNo = async (
  db: V2Db,
  conversationId: string,
  turn: number,
  role: MessageRole,
): Promise<number> => {
  const [row] = await db
    .select({ maxBranch: sql<number>`coalesce(max(${v2MessageTable.branchNo}), -1)` })
    .from(v2MessageTable)
    .where(
      and(
        eq(v2MessageTable.conversationId, conversationId),
        eq(v2MessageTable.turn, turn),
        eq(v2MessageTable.role, role),
      ),
    );
  return (row?.maxBranch ?? -1) + 1;
};

// リライト: ユーザー行を新しい枝として差し替える（本文の履歴は残る）。
// 戻り値は新しい表示行の id。対象会話・ターンが無ければ null。
export const rewriteUserMessage = async (
  db: V2Db,
  conversationId: string,
  turn: number,
  content: string,
): Promise<string | null> => {
  const siblings = await listBranchSiblings(db, conversationId, turn, "user");
  if (siblings.length === 0) return null;
  const branchNo = await nextBranchNo(db, conversationId, turn, "user");
  const id = crypto.randomUUID();
  const group = and(
    eq(v2MessageTable.conversationId, conversationId),
    eq(v2MessageTable.turn, turn),
    eq(v2MessageTable.role, "user"),
  );
  await db.batch([
    db.update(v2MessageTable).set({ active: 0 }).where(group),
    db.insert(v2MessageTable).values({
      id,
      conversationId,
      turn,
      role: "user",
      content,
      branchNo,
      active: 1,
      createdAt: Date.now(),
    }),
  ]);
  return id;
};

// 再生成/リライト後の assistant 行を新しい枝として保存する。ユーザー行は触らん。
// chunks・台帳・生成記録は新しい行側へ紐付け、ターンの台帳は最新生成で上書きする。
export const saveAssistantBranch = async (
  db: V2Db,
  input: {
    conversationId: string;
    turn: number;
    content: string;
    action: string | null;
    dialogue: string | null;
    inner: string | null;
    generationId: string | null;
    provider: string | null;
    upstreamId: string | null;
    ledgerJson: string;
  },
): Promise<string> => {
  const branchNo = await nextBranchNo(db, input.conversationId, input.turn, "assistant");
  const id = crypto.randomUUID();
  const now = Date.now();
  const group = and(
    eq(v2MessageTable.conversationId, input.conversationId),
    eq(v2MessageTable.turn, input.turn),
    eq(v2MessageTable.role, "assistant"),
  );
  await db.batch([
    db.update(v2MessageTable).set({ active: 0 }).where(group),
    db.insert(v2MessageTable).values({
      id,
      conversationId: input.conversationId,
      turn: input.turn,
      role: "assistant",
      content: input.content,
      action: input.action,
      dialogue: input.dialogue,
      inner: input.inner,
      generationId: input.generationId,
      provider: input.provider,
      upstreamId: input.upstreamId,
      branchNo,
      active: 1,
      createdAt: now,
    }),
    // 台帳はターンに1本。枝を戻した時の世界状態までは追わんので、常に最新の
    // 生成結果で上書きする（旧台帳は消さず turn 単位で入れ直す運用は後続で検討）。
    db
      .delete(v2LedgerTable)
      .where(
        and(
          eq(v2LedgerTable.conversationId, input.conversationId),
          eq(v2LedgerTable.turn, input.turn),
        ),
      ),
    db.insert(v2LedgerTable).values({
      conversationId: input.conversationId,
      turn: input.turn,
      ledgerJson: input.ledgerJson,
      createdAt: now,
    }),
  ]);
  return id;
};

// 枝を眠らせても記憶は残す（眠った行から取った事実も「あったこと」として残る設計。
// 消したい時は記憶リセット RIT-196 側で対象を選ぶ）。
