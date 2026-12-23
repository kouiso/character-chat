// 一覧の「…」と編集の「…」で同じ確かめを出す（板 StoryEdit 13〜15）。
import { deleteStory } from "../lib/stories";

import { DeleteConfirmSheet } from "./delete-confirm-sheet";

export const StoryDeleteSheet = ({
  storyId,
  chapterCount,
  onDone,
  onClose,
}: {
  storyId: string;
  chapterCount: number;
  onDone: () => void;
  onClose: () => void;
}) => (
  <DeleteConfirmSheet
    title="このストーリーを削除しますか？"
    // 章が無い時は「0 つの章」と言わない（板に絵が無いので、後ろの 1 文だけにする）
    body={
      chapterCount > 0
        ? [`${chapterCount} つの章と、挿絵・4コマ・クリップも`, "一緒に消えます。元に戻せません。"]
        : ["元に戻せません。"]
    }
    failure={{
      message: "ストーリーを削除できませんでした。",
      note: "ストーリーは残っています。",
    }}
    onConfirm={() => deleteStory(storyId)}
    onDone={onDone}
    onClose={onClose}
  />
);
