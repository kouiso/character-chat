// #354/#309: キャラの削除。会話が残っている時は、消える会話を並べて確かめる（板 DeleteConfirm「キャラ」）。
import { useNavigate } from "@tanstack/react-router";
import { useRef, useState } from "react";

import { dayLabel } from "../lib/day-label";
import { fetchConversations, requestDelete } from "../lib/delete-request";

import { ConversationBulkDeleteEntry } from "./conversation-bulk-delete-sheet";
import { DeleteConfirmSheet, DeleteTargetCard } from "./delete-confirm-sheet";

import type { ConversationListItem } from "../server/conversation-list";

const KEPT_LINES = [
  "ストーリー・クリップ・グループの発言は、",
  "「削除された子」として残ります。",
  "元に戻せません。",
];

export const CharacterDeleteSheet = ({
  characterId,
  name,
  conversations,
  onDone,
  onClose,
}: {
  characterId: string;
  name: string;
  conversations: ConversationListItem[];
  onDone: () => void;
  onClose: () => void;
}) => {
  const withConversations = conversations.length > 0;
  return (
    <DeleteConfirmSheet
      title={
        withConversations ? (
          <>
            {name}を、<span className="v2-confirm-nowrap">会話ごと削除しますか？</span>
          </>
        ) : (
          `${name}を削除しますか？`
        )
      }
      target={
        withConversations && (
          <DeleteTargetCard>
            <ul className="v2-confirm-rows">
              {conversations.map((item) => (
                <li key={item.id}>
                  <span>{item.name}</span>
                  <span>{dayLabel(item.updatedAt)}</span>
                </li>
              ))}
            </ul>
          </DeleteTargetCard>
        )
      }
      body={[
        withConversations
          ? `会話 ${conversations.length} 件と、記憶・アルバムが消えます。`
          : `${name}の記憶とアルバムが消えます。`,
        ...KEPT_LINES,
      ]}
      failure={{ message: "キャラを削除できませんでした。", note: "キャラは残っています。" }}
      onConfirm={() => requestDelete(`/api/characters/${encodeURIComponent(characterId)}`)}
      onDone={onDone}
      onClose={onClose}
    />
  );
};

export const CharacterDeleteButton = ({
  characterId,
  name,
  label,
  onDeleted,
}: {
  characterId: string;
  name: string;
  // マイ画面の行など狭い場所では短い文に切り替える
  label?: string;
  // 一覧の行から消す時は画面遷移ではなく行の除去で済ます
  onDeleted?: () => void;
}) => {
  const [conversations, setConversations] = useState<ConversationListItem[] | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const loading = useRef(false);
  const navigate = useNavigate();

  // 消える会話を数えられないまま確かめを出すと、少なく見せてしまうので開かない
  const openSheet = async () => {
    if (loading.current) return;
    loading.current = true;
    setLoadFailed(false);
    try {
      setConversations(await fetchConversations(characterId));
    } catch {
      setLoadFailed(true);
    } finally {
      loading.current = false;
    }
  };

  return (
    <>
      <button type="button" className="v2-profile-delete-entry" onClick={() => void openSheet()}>
        {label ?? "このキャラを解除する"}
      </button>
      {loadFailed && <p role="alert">会話を読み込めませんでした。</p>}
      {conversations && (
        <CharacterDeleteSheet
          characterId={characterId}
          name={name}
          conversations={conversations}
          onDone={() => {
            setConversations(null);
            if (onDeleted) onDeleted();
            else void navigate({ to: "/my" });
          }}
          onClose={() => setConversations(null)}
        />
      )}
    </>
  );
};

// プロフィール画面の「解除」節。見出しと間隔をこちらへ寄せて、画面側の分岐を増やさない
export const DeleteCharacterSection = ({
  characterId,
  name,
}: {
  characterId: string;
  name?: string;
}) => (
  <>
    <div className="v2-profile-spacer-24" aria-hidden="true" />
    <h2 className="v2-profile-section">解除</h2>
    <ConversationBulkDeleteEntry characterId={characterId} characterName={name ?? "この子"} />
    <CharacterDeleteButton characterId={characterId} name={name ?? "この子"} />
  </>
);
