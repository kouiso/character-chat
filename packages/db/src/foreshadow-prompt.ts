import { sql } from "drizzle-orm";
import { z } from "zod";

import type { V2Db } from "./client";

const unlockedForeshadowRowSchema = z.object({
  id: z.string(),
  hint: z.string(),
  reveal: z.string(),
});

// 手で解放した伏線は次のターンから確定済みの設定資料として渡す。
// 未解放の reveal はここへ載せず、条件や伏線の存在もモデルへ見せない。
export const loadUnlockedForeshadowPromptEntries = async (
  db: V2Db,
  conversationId: string,
): Promise<{ id: string; content: string }[]> => {
  const rows = z
    .array(unlockedForeshadowRowSchema)
    .parse(
      await db.all(sql`
        SELECT f.id, f.hint, f.reveal
        FROM v2_foreshadow_unlock u
        JOIN v2_foreshadow f ON f.id = u.foreshadow_id
        WHERE u.conversation_id = ${conversationId}
        ORDER BY f.ord ASC
      `),
    );
  return rows.map((row) => ({
    id: `foreshadow:${row.id}`,
    content: `【解放済み伏線】${row.hint}: ${row.reveal}`,
  }));
};
