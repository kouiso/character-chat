// 場面台帳の表示・手直しパネル（RIT-118）。
// 直した値は PATCH /api/chat/:id/ledger で最新台帳行を上書きし、次のターンの指示文へ入る。
import { useEffect, useRef, useState, type ReactNode } from "react";

import { LedgerError, loadLedger, saveLedger, type LedgerData } from "../lib/ledger";
import { TOAST_MS } from "../lib/toast";
import { HomeLink, LedgerAlert, LedgerBlank } from "./ledger-card";
import { fromDraft, toDraft, type LedgerDraft } from "./ledger-draft";
import { LedgerEdit, type SaveFailure } from "./ledger-edit";
import { LedgerView } from "./ledger-view";
import { RetrySurfaceButton, Skel } from "./screen-state";
import { TalkSheet } from "./talk-sheet";
import { UnsavedConfirmSheet } from "./confirm-sheet";

export const formatMap = (map: Record<string, string>): string =>
  Object.entries(map)
    .map(([key, value]) => `${key}:${value}`)
    .join("\n");

// 「名前:状態」を行ごとに書く形。コロンの無い行は捨てる（中途半端な行で全部を失敗させんため）。
export const parseMapText = (text: string): Record<string, string> =>
  Object.fromEntries(
    text
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line.includes(":"))
      .map((line) => {
        const at = line.indexOf(":");
        return [line.slice(0, at).trim(), line.slice(at + 1).trim()];
      })
      .filter(([key]) => key.length > 0),
  );

type Loaded =
  | { kind: "loading" | "empty" | "failed" | "offline" | "missing" }
  | { kind: "ready"; ledger: LedgerData };

type Editing = {
  draft: LedgerDraft;
  initial: LedgerDraft;
  phase: LedgerData["phase"];
  saving: boolean;
  // none は「直す台帳がもう無い」
  problem: SaveFailure | "none" | "missing" | null;
};

const isOffline = (error: unknown) => !navigator.onLine || error instanceof TypeError;
const isMissing = (error: unknown) => error instanceof LedgerError && error.kind === "missing";

const failureOf = (error: unknown): "missing" | "offline" | "failed" => {
  if (isMissing(error)) return "missing";
  return isOffline(error) ? "offline" : "failed";
};

const SKELETON_WIDTHS = [64, 72, 64, 120, 184, 64, 168, 232];

const MissingCard = () => (
  <LedgerAlert title="この会話が見つかりませんでした。">
    <HomeLink />
  </LedgerAlert>
);

// 読み込みの結果ごとの中身（板 Scene の 4〜8）。
const LoadedBody = ({
  view,
  onEdit,
  onRetry,
}: {
  view: Loaded;
  onEdit: () => void;
  onRetry: () => void;
}) => {
  switch (view.kind) {
    case "ready":
      return <LedgerView ledger={view.ledger} onEdit={onEdit} />;
    case "loading":
      return (
        <div role="status" aria-label="読み込んでいます" className="v2-scene-loading v2-skel-anim">
          {SKELETON_WIDTHS.map((width, index) => (
            <div key={index} aria-hidden="true">
              <span className="v2-scene-loading-label">
                <Skel width={40} height={12} hi />
              </span>
              <Skel width={width} height={12} hi />
            </div>
          ))}
        </div>
      );
    case "empty":
      return (
        <LedgerBlank
          title="まだ、場面の記録はありません"
          lines={["最初の返事が届くと、", "ここに記録が始まります。"]}
        />
      );
    case "missing":
      return <MissingCard />;
    default:
      return (
        <LedgerAlert
          title={view.kind === "offline" ? "オフラインです。" : "場面を読み込めませんでした。"}
          notes={view.kind === "offline" ? ["つながったら、もう一度読み込めます。"] : []}
        >
          <RetrySurfaceButton onRetry={onRetry} />
        </LedgerAlert>
      );
  }
};

type LedgerPanelProps = {
  characterId: string;
  getConversationId: () => string | null;
  trigger?: ReactNode;
  // 場面帯のように中身だけでは何の操作か分からん時の読み上げ（板の文）。
  triggerLabel?: string;
  // 直した値を、パネルの外の表示（場面帯など）へ読み直させる。
  onSaved?: () => void;
};

export const LedgerPanel = ({
  characterId,
  getConversationId,
  trigger,
  triggerLabel,
  onSaved,
}: LedgerPanelProps) => {
  const [open, setOpen] = useState(false);
  const [view, setView] = useState<Loaded>({ kind: "loading" });
  const [editing, setEditing] = useState<Editing | null>(null);
  // 0 は確かめを出していない。出し直すたびに増やして作り直し、いちばん上へ重ねる
  const [confirming, setConfirming] = useState(0);
  const [saved, setSaved] = useState(false);
  // 閉じた後や読み直した後に届いた古い返事を捨てる番号
  const request = useRef(0);

  useEffect(() => {
    if (!saved) return;
    const timer = setTimeout(() => setSaved(false), TOAST_MS);
    return () => clearTimeout(timer);
  }, [saved]);

  const load = async () => {
    const id = ++request.current;
    const conversationId = getConversationId();
    if (!conversationId) {
      setView({ kind: "empty" });
      return;
    }
    setView({ kind: "loading" });
    try {
      const ledger = await loadLedger(characterId, conversationId, new AbortController().signal);
      if (id !== request.current) return;
      setView(ledger ? { kind: "ready", ledger } : { kind: "empty" });
    } catch (error) {
      if (id === request.current) setView({ kind: failureOf(error) });
    }
  };

  const close = () => {
    request.current += 1;
    setOpen(false);
    setEditing(null);
    setConfirming(0);
    setSaved(false);
  };

  const openPanel = () => {
    if (open) {
      close();
      return;
    }
    setOpen(true);
    void load();
  };

  const startEdit = () => {
    if (view.kind !== "ready") return;
    const draft = toDraft(view.ledger);
    setSaved(false);
    setEditing({
      draft,
      initial: draft,
      phase: view.ledger.phase,
      saving: false,
      problem: null,
    });
  };

  const leaveEdit = () => {
    if (!editing) {
      close();
      return;
    }
    // 保存の返事を待つ間は閉じない。結果が出る前に入れた内容を手放さないため。
    if (editing.saving) return;
    // 直す相手が無くなった時は、古い一覧へ戻さずに閉じる
    if (editing.problem === "none" || editing.problem === "missing") {
      close();
      return;
    }
    if (JSON.stringify(editing.draft) === JSON.stringify(editing.initial)) setEditing(null);
    else setConfirming((count) => count + 1);
  };

  const save = async () => {
    const conversationId = getConversationId();
    if (!conversationId || !editing || editing.saving) return;
    const id = ++request.current;
    const next = fromDraft(editing.draft, editing.phase);
    setEditing({ ...editing, saving: true, problem: null });
    const fail = (problem: Editing["problem"]) =>
      setEditing((current) => current && { ...current, saving: false, problem });
    try {
      const turn = await saveLedger(characterId, conversationId, next);
      if (id !== request.current) return;
      if (turn === null) {
        fail("none");
        return;
      }
      setView({ kind: "ready", ledger: next });
      setEditing(null);
      setSaved(true);
      onSaved?.();
    } catch (error) {
      if (id === request.current) fail(failureOf(error));
    }
  };

  const editBody = (current: Editing) => {
    if (current.problem === "missing") return <MissingCard />;
    if (current.problem === "none") {
      return (
        <LedgerBlank
          title="まだ、直せる場面はありません"
          lines={["最初の返事が届いてから直せます。"]}
        />
      );
    }
    return (
      <LedgerEdit
        draft={current.draft}
        saving={current.saving}
        failure={current.problem}
        onChange={(draft) => setEditing({ ...current, draft })}
        onSave={() => void save()}
      />
    );
  };

  return (
    <div className="v2-ledger">
      <button
        type="button"
        className="v2-ledger-toggle"
        aria-label={triggerLabel}
        onClick={openPanel}
      >
        {trigger ?? "いまの場面"}
      </button>
      {open && (
        <TalkSheet
          title={editing ? "いまの場面を直す" : "いまの場面"}
          closeLabel={editing ? "直すのをやめる" : "いまの場面を閉じる"}
          onClose={leaveEdit}
        >
          <div className="v2-scene">
            {editing ? (
              editBody(editing)
            ) : (
              <LoadedBody view={view} onEdit={startEdit} onRetry={() => void load()} />
            )}
            {saved && (
              <p role="status" className="v2-scene-saved">
                保存しました　次の返事から反映されます
              </p>
            )}
          </div>
          {confirming > 0 && (
            <UnsavedConfirmSheet
              key={confirming}
              onKeep={() => setConfirming(0)}
              onDiscard={() => {
                setConfirming(0);
                setEditing(null);
              }}
            />
          )}
        </TalkSheet>
      )}
    </div>
  );
};
