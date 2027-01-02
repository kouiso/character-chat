// #309 板 DeleteConfirm「画像」。どの画像かを小さく見せて確かめる。
import { dayLabel } from "../lib/day-label";
import { deleteChatImage } from "../lib/chat-session";

import { DeleteConfirmSheet, DeleteTargetCard } from "./delete-confirm-sheet";

import type { ChatImageEntry } from "../lib/chat-session";

const timeLabel = (epochMs: number) =>
  new Date(epochMs).toLocaleTimeString("ja-JP", {
    hour: "numeric",
    minute: "2-digit",
    timeZone: "Asia/Tokyo",
  });

export const ImageDeleteSheet = ({
  characterId,
  characterName,
  conversationId,
  conversationName,
  entry,
  onDone,
  onClose,
}: {
  characterId: string;
  characterName: string;
  conversationId: string;
  // 取れるまでは空。日時だけを出す
  conversationName: string;
  entry: ChatImageEntry;
  onDone: () => void;
  onClose: () => void;
}) => (
  <DeleteConfirmSheet
    title="この画像を削除しますか？"
    target={
      <DeleteTargetCard className="v2-confirm-image">
        {entry.mediaKind === "video" ? (
          <video src={entry.imageUrl} preload="metadata" muted />
        ) : (
          <img src={entry.imageUrl} alt="" />
        )}
        <span>
          <span className="v2-confirm-image-name">{characterName}</span>
          <span className="v2-confirm-image-note">
            {[conversationName, `${dayLabel(entry.createdAt)} ${timeLabel(entry.createdAt)}`]
              .filter(Boolean)
              .join(" ・ ")}
          </span>
        </span>
      </DeleteTargetCard>
    }
    body={["アルバムと会話の両方から消えます。", "元に戻せません。"]}
    failure={{ message: "画像を削除できませんでした。", note: "画像は残っています。" }}
    onConfirm={() => deleteChatImage(characterId, conversationId, entry.messageId)}
    onDone={onDone}
    onClose={onClose}
  />
);
