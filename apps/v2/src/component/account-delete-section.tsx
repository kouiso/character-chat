// #354: アカウント単位の削除。キャラ・会話・設定が全部消える取り消せない操作。
// 2段階の確認を挟み、やめるを主の見た目にする。
import { useNavigate } from "@tanstack/react-router";
import { useState } from "react";

import "./profile-screen.css";

export const AccountDeleteSection = () => {
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const navigate = useNavigate();

  const run = () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    void fetch("/api/account", { method: "DELETE" })
      .then(async (res) => {
        if (!res.ok) {
          const body = (await res.json().catch(() => null)) as { message?: string } | null;
          throw new Error(body?.message ?? "削除できませんでした。");
        }
        setConfirming(false);
        await navigate({ to: "/" });
      })
      .catch((cause: unknown) =>
        setError(cause instanceof Error ? cause.message : "削除できませんでした。"),
      )
      .finally(() => setBusy(false));
  };

  if (!confirming) {
    return (
      <button type="button" className="v2-profile-delete-entry" onClick={() => setConfirming(true)}>
        アカウントを削除する
      </button>
    );
  }
  return (
    <div className="v2-profile-delete-confirm" role="alertdialog" aria-label="アカウント削除の確認">
      <p>アカウントを削除します。キャラ・会話・記憶・設定が全部消えて、元には戻りません。</p>
      <div className="v2-profile-delete-actions">
        <button
          type="button"
          className="v2-profile-delete-cancel"
          disabled={busy}
          onClick={() => setConfirming(false)}
        >
          やめる
        </button>
        <button type="button" className="v2-profile-delete-run" disabled={busy} onClick={run}>
          {busy ? "消しています…" : "全部消す"}
        </button>
      </div>
      {error && <p role="alert">{error}</p>}
    </div>
  );
};
