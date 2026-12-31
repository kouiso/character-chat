// 失敗ターン（user があり、assistant が空だけの turn）を SQL 側で外す共通部品。
// エンジンの履歴窓と要約の窓が同じ行を見るよう、判定を 1 箇所に閉じる。
import { sql, type SQLWrapper } from "drizzle-orm";

import { v2MessageTable } from "./v2-schema";

// SQLite の trim() 既定は半角空白だけなので、JS の trim と同じ空白を明示する。
export const JS_TRIM_CODEPOINTS =
  "char(9,10,11,12,13,32,160,5760,8192,8193,8194,8195,8196,8197,8198,8199,8200,8201,8202,8232,8233,8239,8287,12288,65279)";

export const deadTurnExclusionSql = (input: { conversationId: string; beforeTurn?: number }) => sql`
  not exists (
    select 1 from v2_message dead_scope
    where dead_scope.conversation_id = ${input.conversationId}
      and dead_scope.active = 1
      and dead_scope.turn = ${v2MessageTable.turn}
      ${input.beforeTurn === undefined ? sql`` : sql`and dead_scope.turn < ${input.beforeTurn}`}
    group by dead_scope.turn
    having max(case when dead_scope.role = 'user' then 1 else 0 end) = 1
      and count(case when dead_scope.role = 'assistant' then 1 end) > 0
      and count(case when dead_scope.role = 'assistant' and trim(dead_scope.content, ${sql.raw(JS_TRIM_CODEPOINTS)}) = '' then 1 end) = count(case when dead_scope.role = 'assistant' then 1 end)
  )`;

// 戻して眠った場面の記録（台帳・伏線の解放）を外す。画像などの行は末尾の番号に載るので、
// 番号の大小だけでは眠った番号を見分けられん。
export const shownTurnSql = (conversationId: string, turn: SQLWrapper) => sql`
  exists (
    select 1 from v2_message shown_scope
    where shown_scope.conversation_id = ${conversationId}
      and shown_scope.turn = ${turn}
      and shown_scope.active = 1
  )`;

// 会話をまたいで探す素の SQL 用。上と同じ判定を、行の別名に相関させる。
export const deadTurnExclusionText = (alias: string): string =>
  "NOT EXISTS (SELECT 1 FROM v2_message dead_scope " +
  `WHERE dead_scope.conversation_id = ${alias}.conversation_id ` +
  `AND dead_scope.turn = ${alias}.turn AND dead_scope.active = 1 ` +
  "GROUP BY dead_scope.turn " +
  "HAVING max(case when dead_scope.role = 'user' then 1 else 0 end) = 1 " +
  "AND count(case when dead_scope.role = 'assistant' then 1 end) > 0 " +
  "AND count(case when dead_scope.role = 'assistant' " +
  `AND trim(dead_scope.content, ${JS_TRIM_CODEPOINTS}) = '' then 1 end) ` +
  "= count(case when dead_scope.role = 'assistant' then 1 end))";
