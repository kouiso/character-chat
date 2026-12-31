// グループの顔ぶれ。どの画面でも、残っている最初の子を顔にし、全員削除されていれば人の図像を出す
//（WORDING 10'）。
export const EVERYONE_DELETED = "みんな削除されました";

// 削除した子は memberIds に残っていても一覧に居ないので、ここで抜ける。
export const presentMembers = <T>(
  memberIds: readonly string[],
  byId: ReadonlyMap<string, T>,
): T[] => memberIds.flatMap((id) => byId.get(id) ?? []);
