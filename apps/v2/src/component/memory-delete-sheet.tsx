// 記憶 1 件の削除の確かめ（板 DeleteConfirm「記憶」）。消す前に必ずもう一段挟む。
import { removeMemory, type Memory } from "../lib/memories";

import { DeleteConfirmSheet, DeleteTargetCard } from "./delete-confirm-sheet";

export const MemoryDeleteSheet = ({
  characterId,
  memory,
  onCancel,
  onDeleted,
}: {
  characterId: string;
  memory: Memory;
  onCancel: () => void;
  onDeleted: (memory: Memory) => void;
}) => (
  <DeleteConfirmSheet
    title="この記憶を削除しますか？"
    target={<DeleteTargetCard className="v2-confirm-text">{memory.content}</DeleteTargetCard>}
    body={["この記憶だけが消えます。"]}
    failure={{ message: "記憶を削除できませんでした。", note: "記憶は残っています。" }}
    onConfirm={() => removeMemory(characterId, memory.id)}
    onDone={() => onDeleted(memory)}
    onClose={onCancel}
  />
);
