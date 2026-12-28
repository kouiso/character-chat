// 履歴の「…」と、そこから開くシート（板 History の行・右上の「…」、名前を変える、確かめ）。
import { useState } from "react";

import { showToast } from "../lib/toast";

import { ConversationBulkDeleteSheet } from "./conversation-bulk-delete-sheet";
import { ConversationDeleteSheet } from "./conversation-delete-sheet";
import { GroupDeleteSheet } from "./group-delete-sheet";
import { TalkSheet } from "./talk-sheet";
import { ConversationNameForm } from "./talk-conversation-forms";

import type { HistoryDeletion } from "../hook/use-history";
import type { HistoryItem } from "../server/api-history";

import "./talk-screen.css";
import "./talk-menu.css";

export type HistorySheetTarget = { kind: "all" } | { kind: "row"; item: HistoryItem };

const PencilIcon = () => (
  <svg viewBox="0 0 24 24" aria-hidden="true">
    <path d="M4 20l1-4L16 5l3 3L8 19l-4 1z" />
    <path d="M14 7l3 3" />
  </svg>
);

const TrashIcon = () => (
  <svg viewBox="0 0 24 24" aria-hidden="true">
    <path d="M5 7h14M9 7V5h6v2M7 7l1 12a1 1 0 0 0 1 1h6a1 1 0 0 0 1-1l1-12" />
  </svg>
);

const DeleteItem = ({ label, onClick }: { label: string; onClick: () => void }) => (
  <button type="button" className="v2-talk-menu-item v2-history-delete" onClick={onClick}>
    <TrashIcon />
    <span className="v2-talk-menu-label">{label}</span>
  </button>
);

const RowSheet = ({
  item,
  onClose,
  onDeleted,
}: {
  item: HistoryItem;
  onClose: () => void;
  onDeleted: (deleted: HistoryDeletion) => void;
}) => {
  const [step, setStep] = useState<"menu" | "rename" | "delete">("menu");

  if (step === "delete") {
    return item.characterId === null ? (
      <GroupDeleteSheet
        groupId={item.id}
        title={item.title}
        onDone={() => {
          onClose();
          onDeleted({ kind: "row", item });
        }}
        onClose={onClose}
      />
    ) : (
      <ConversationDeleteSheet
        characterId={item.characterId}
        conversationId={item.id}
        name={item.title}
        onDone={() => {
          onClose();
          showToast({ text: "会話を削除しました" });
          onDeleted({ kind: "row", item });
        }}
        onClose={onClose}
      />
    );
  }
  if (step === "rename" && item.characterId !== null) {
    return (
      <TalkSheet title="会話の名前を変える" closeLabel="名前を変えるのをやめる" onClose={onClose}>
        <ConversationNameForm
          target={{ characterId: item.characterId, conversationId: item.id }}
          title={item.storedTitle}
          displayTitle={item.title}
          onDone={onClose}
        />
      </TalkSheet>
    );
  }
  return (
    <TalkSheet
      title={item.kind === "group" ? item.title : `${item.names} ・ ${item.title}`}
      closeLabel="操作を閉じる"
      onClose={onClose}
    >
      <div className="v2-talk-menu-card v2-history-menu">
        {item.kind === "chat" && (
          <button type="button" className="v2-talk-menu-item" onClick={() => setStep("rename")}>
            <PencilIcon />
            <span className="v2-talk-menu-label">会話の名前を変える</span>
          </button>
        )}
        <DeleteItem label="会話を削除" onClick={() => setStep("delete")} />
      </div>
    </TalkSheet>
  );
};

const AllSheet = ({
  onClose,
  onChanged,
  onDeleted,
}: {
  onClose: () => void;
  onChanged: () => void;
  onDeleted: (deleted: HistoryDeletion) => void;
}) => {
  const [confirming, setConfirming] = useState(false);
  if (confirming) {
    return (
      <ConversationBulkDeleteSheet
        scope={{ kind: "all" }}
        onDone={() => {
          onClose();
          showToast({ text: "会話を削除しました" });
          onDeleted({ kind: "all" });
        }}
        onClose={() => {
          onClose();
          // 一部だけ消えた後に閉じても一覧を合わせる
          onChanged();
        }}
      />
    );
  }
  return (
    <TalkSheet title="履歴" closeLabel="操作を閉じる" onClose={onClose}>
      <div className="v2-talk-menu-card v2-history-menu">
        <DeleteItem label="履歴をすべて削除" onClick={() => setConfirming(true)} />
      </div>
    </TalkSheet>
  );
};

export const HistorySheet = ({
  target,
  onClose,
  onChanged,
  onDeleted,
}: {
  target: HistorySheetTarget;
  onClose: () => void;
  onChanged: () => void;
  onDeleted: (deleted: HistoryDeletion) => void;
}) =>
  target.kind === "all" ? (
    <AllSheet onClose={onClose} onChanged={onChanged} onDeleted={onDeleted} />
  ) : (
    <RowSheet item={target.item} onClose={onClose} onDeleted={onDeleted} />
  );
