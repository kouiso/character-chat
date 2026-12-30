// #309 板 DeleteConfirm「グループ」。
import { requestDelete } from "../lib/delete-request";

import { DeleteConfirmSheet } from "./delete-confirm-sheet";

export const GroupDeleteSheet = ({
  groupId,
  title,
  onDone,
  onClose,
}: {
  groupId: string;
  title: string;
  onDone: () => void;
  onClose: () => void;
}) => (
  <DeleteConfirmSheet
    title="このグループを削除しますか？"
    body={[`「${title}」が消えます。`, "元に戻せません。"]}
    failure={{ message: "グループを削除できませんでした。", note: "グループは残っています。" }}
    onConfirm={() => requestDelete(`/api/groups/${encodeURIComponent(groupId)}`)}
    onDone={onDone}
    onClose={onClose}
  />
);
