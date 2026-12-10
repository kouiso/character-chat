import { useEffect, useState } from "react";

import {
  loadConversationForeshadows,
  setConversationForeshadowUnlocked,
  ForeshadowRequestError,
  type ConversationForeshadow,
} from "../lib/foreshadows";

// 会話へ結ばれたストーリーの伏線だけを出す。ストーリー未連携の会話では API が 404 へなるので、
// その会話ではパネル自体を出さない。
export const ConversationForeshadowPanel = ({
  characterId,
  conversationId,
  disabled,
  refreshKey,
}: {
  characterId: string;
  conversationId: string | null;
  disabled: boolean;
  refreshKey: number;
}) => {
  const [rows, setRows] = useState<ConversationForeshadow[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!conversationId) return;
    let active = true;
    void loadConversationForeshadows(characterId, conversationId)
      .then((loaded) => {
        if (!active) return;
        setRows(loaded);
        setError(null);
      })
      .catch((error: unknown) => {
        if (!active) return;
        if (error instanceof ForeshadowRequestError && error.status === 404) {
          setRows([]);
          return;
        }
        setError("伏線を読み込めませんでした。");
      });
    return () => {
      active = false;
    };
  }, [characterId, conversationId, refreshKey]);

  if (!conversationId) return null;
  if (!rows) return error ? <p role="alert">{error}</p> : null;
  if (rows.length === 0) return null;
  const unlockedCount = rows.filter((row) => row.unlockedTurn !== null).length;

  const change = (foreshadowId: string, unlocked: boolean) => {
    setBusy(true);
    setError(null);
    void setConversationForeshadowUnlocked(characterId, { conversationId, foreshadowId, unlocked })
      .then(setRows)
      .catch(() => setError("伏線の状態を変えられませんでした。"))
      .finally(() => setBusy(false));
  };

  return (
    <details className="v2-foreshadow-panel">
      <summary>
        伏線{" "}
        <span className="v2-talk-row-value">
          {unlockedCount}/{rows.length}
        </span>
      </summary>
      {error && <p role="alert">{error}</p>}
      <ul>
        {rows.map((row) => {
          const unlocked = row.unlockedTurn !== null;
          return (
            <li key={row.id}>
              <strong>{row.hint}</strong>
              <p>条件: {row.condition}</p>
              {unlocked ? (
                <>
                  <p>{row.reveal}</p>
                  <p>{row.unlockedBy === "manual" ? "手で解放済み" : "モデルが解放済み"}</p>
                </>
              ) : (
                <p>未解放</p>
              )}
              <button
                type="button"
                disabled={disabled || busy}
                onClick={() => change(row.id, !unlocked)}
              >
                {unlocked ? "解放を取り消す" : "解放する"}
              </button>
            </li>
          );
        })}
      </ul>
    </details>
  );
};
