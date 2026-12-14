// R2 実体を作る前の予約と、保存完了後の解除。予約は削除処理が実体キーを拾う
// ためだけの物なので、本文やキャラ id は置かない。
import { eq } from "drizzle-orm";

import type { V2Db } from "./client";
import { v2R2ObjectReservationTable } from "./v2-schema";

export const insertR2ObjectReservation = async (
  db: V2Db,
  input: { objectKey: string; conversationId: string },
): Promise<void> => {
  await db.insert(v2R2ObjectReservationTable).values({
    objectKey: input.objectKey,
    conversationId: input.conversationId,
    createdAt: Date.now(),
  });
};

export const deleteR2ObjectReservationStatement = (db: V2Db, objectKey: string) =>
  db.delete(v2R2ObjectReservationTable).where(eq(v2R2ObjectReservationTable.objectKey, objectKey));

export const deleteR2ObjectReservation = async (db: V2Db, objectKey: string): Promise<void> => {
  await deleteR2ObjectReservationStatement(db, objectKey);
};
