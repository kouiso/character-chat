// ≡ メニューのシート（板 TalkMenu）。行の一覧と、名前・関係の入力を同じシートで切り替える。
import { useCallback, useEffect, useState, type ReactNode } from "react";

import { conversationDisplayTitle } from "../lib/conversation-meta";
import { loadConversationMeta, type ConversationMeta } from "../lib/conversation-meta-client";
import { ConversationDeleteButton } from "./conversation-delete-button";
import { GalleryPanel } from "./gallery-panel";
import { ProactiveToggle } from "./proactive-toggle";
import { AlertIcon, RefreshIcon } from "./screen-state";
import { ConversationNameForm, ConversationRelationForm } from "./talk-conversation-forms";
import { TalkIcon } from "./talk-icon";
import { TalkSheet } from "./talk-sheet";
import "./talk-menu.css";

type View = "menu" | "name" | "relation";

const TITLES: Record<View, string> = {
  menu: "メニュー",
  name: "会話の名前を変える",
  relation: "ふたりの関係",
};

// 閉じるボタンの名前は、閉じる物に合わせて板の文にする。
const CLOSE_LABELS: Record<View, string> = {
  menu: "メニューを閉じる",
  name: "名前を変えるのをやめる",
  relation: "ふたりの関係を閉じる",
};

type MetaLoad =
  | { phase: "none" }
  | { phase: "loading" }
  | { phase: "error" }
  | { phase: "ready"; meta: ConversationMeta };

const useConversationMeta = (characterId: string, conversationId: string | null) => {
  const [load, setLoad] = useState<MetaLoad>({ phase: conversationId ? "loading" : "none" });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!conversationId) return;
    const abort = new AbortController();
    void loadConversationMeta(characterId, conversationId, abort.signal)
      .then((meta) => {
        if (!abort.signal.aborted) setLoad(meta ? { phase: "ready", meta } : { phase: "none" });
      })
      .catch(() => {
        if (!abort.signal.aborted) setLoad({ phase: "error" });
      });
    return () => abort.abort();
  }, [characterId, conversationId, attempt]);
  const retry = useCallback(() => {
    setLoad({ phase: "loading" });
    setAttempt((count) => count + 1);
  }, []);
  return { load, retry };
};

const Row = ({
  label,
  value,
  href,
  onClick,
  disabled,
  chevron = true,
}: {
  label: string;
  value?: ReactNode;
  href?: string;
  onClick?: () => void;
  disabled?: boolean;
  chevron?: boolean;
}) => {
  const content = (
    <>
      <span className="v2-talk-menu-label">{label}</span>
      <span className="v2-talk-menu-value">{value}</span>
      {chevron && <TalkIcon name="next" />}
    </>
  );
  if (href && !disabled) {
    return (
      <a className="v2-talk-menu-item" href={href}>
        {content}
      </a>
    );
  }
  return (
    <button type="button" className="v2-talk-menu-item" onClick={onClick} disabled={disabled}>
      {content}
    </button>
  );
};

export const TalkMenuSheet = ({
  characterId,
  characterName,
  conversationId,
  onRestart,
  onJumpToMessage,
  onChanged,
  onDeleted,
  onClose,
}: {
  characterId: string;
  characterName: string;
  conversationId: string | null;
  onRestart: () => void;
  onJumpToMessage: (messageId: string, turn: number) => void;
  onChanged: () => void;
  onDeleted: () => void;
  onClose: () => void;
}) => {
  const [view, setView] = useState<View>("menu");
  // 削除の確かめを出している間はメニューを隠す（板はシートだけ）
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const { load, retry } = useConversationMeta(characterId, conversationId);
  const meta = load.phase === "ready" ? load.meta : null;
  const displayTitle = meta
    ? conversationDisplayTitle(meta.title, characterName, meta.createdAt)
    : "";
  const base = `/chat/${encodeURIComponent(characterId)}`;
  const profile = `/characters/${encodeURIComponent(characterId)}`;

  const body = () => {
    if (view !== "menu" && meta && conversationId) {
      const target = { characterId, conversationId };
      return view === "name" ? (
        <ConversationNameForm
          target={target}
          title={meta.title}
          displayTitle={displayTitle}
          onDone={onClose}
        />
      ) : (
        <ConversationRelationForm target={target} relation={meta.relation} onDone={onClose} />
      );
    }
    return (
      <>
        <div className="v2-talk-menu-card">
          <Row
            label={`${characterName}との設定`}
            value="声・話しかける"
            href={`${profile}/settings`}
          />
          <Row label="記憶" href={`${base}/memory`} />
          <Row label="資料" href={`${base}/documents`} />
          <Row label="プロフィール" value="つぶやき・日記 ほか" href={profile} />
        </div>
        <ProactiveToggle characterId={characterId} />
        <div className="v2-talk-menu-card">
          <Row
            label="ふたりの関係"
            value={meta && (meta.relation || "決めない")}
            onClick={() => setView("relation")}
            disabled={!meta}
          />
          <Row
            label="会話の名前"
            value={displayTitle}
            onClick={() => setView("name")}
            disabled={!meta}
          />
          <Row
            label="この会話のアルバム"
            value={meta && `画像 ${meta.imageCount} 枚`}
            href={
              conversationId
                ? `${base}/album?conversationId=${encodeURIComponent(conversationId)}`
                : undefined
            }
            disabled={!meta}
          />
          <Row label="はじめから話す" onClick={onRestart} chevron={false} />
        </div>
        {load.phase === "error" && (
          <div className="v2-talk-form-failure" role="alert">
            <AlertIcon />
            <span>
              <span>この会話を読み込めませんでした。</span>
            </span>
            <button type="button" onClick={retry}>
              <RefreshIcon />
              もう一度
            </button>
          </div>
        )}
        <GalleryPanel
          characterId={characterId}
          characterName={characterName}
          getConversationId={() => conversationId}
          onJumpToMessage={onJumpToMessage}
          onChanged={onChanged}
        />
        <ConversationDeleteButton
          characterId={characterId}
          characterName={characterName}
          conversationId={conversationId}
          conversationName={displayTitle}
          onDeleted={onDeleted}
          onOpenChange={setConfirmingDelete}
        />
      </>
    );
  };

  return (
    <TalkSheet
      title={TITLES[view]}
      closeLabel={CLOSE_LABELS[view]}
      onClose={onClose}
      open={!confirmingDelete}
    >
      {body()}
    </TalkSheet>
  );
};
