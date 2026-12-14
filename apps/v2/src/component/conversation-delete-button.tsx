// #171: 会話 1 件の削除入口。取り消せない操作なので、メニューの中で確認を挟む。
// 失敗時は確認を閉じず、利用者が「やめる」か「もう一度」を選べる状態に残す。
import { useState } from "react";

export const ConversationDeleteButton = ({
  characterId,
  characterName,
  conversationId,
  onDeleted,
}: {
  characterId: string;
  characterName: string;
  conversationId: string | null;
  onDeleted: () => void;
}) => {
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!conversationId) return null;

  const run = () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    void fetch(
      `/api/chat/${encodeURIComponent(characterId)}/conversation?conversationId=${encodeURIComponent(conversationId)}`,
      { method: "DELETE" },
    )
      .then(async (response) => {
        if (!response.ok) {
          const body = (await response.json().catch(() => null)) as { message?: string } | null;
          throw new Error(body?.message ?? "会話を削除できませんでした。");
        }
        setConfirming(false);
        onDeleted();
      })
      .catch((cause: unknown) =>
        setError(cause instanceof Error ? cause.message : "会話を削除できませんでした。"),
      )
      .finally(() => setBusy(false));
  };

  if (!confirming) {
    return (
      <button type="button" className="v2-talk-menu-row" onClick={() => setConfirming(true)}>
        会話を削除
      </button>
    );
  }

  return (
    <div className="v2-talk-delete-confirm" role="alertdialog" aria-label="会話削除の確認">
      <strong>この会話を削除しますか？</strong>
      <p>「{characterName}との会話」のやり取りと、この会話の記憶・アルバムが消えます。</p>
      <p>元に戻せません。</p>
      {error ? (
        <div role="alert">
          <p>会話を削除できませんでした。</p>
          <p>会話は残っています。</p>
          {error !== "会話を削除できませんでした。" && <p>{error}</p>}
        </div>
      ) : null}
      <div className="v2-talk-delete-actions">
        <button type="button" disabled={busy} onClick={() => setConfirming(false)}>
          やめる
        </button>
        <button type="button" className="v2-talk-delete-run" disabled={busy} onClick={run}>
          {busy ? "削除しています" : "削除する"}
        </button>
      </div>
    </div>
  );
};
