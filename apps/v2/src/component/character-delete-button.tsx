// #354: キャラ単位の解除ボタン。会話・記憶・画像が全部消える取り消せない操作なので、
// 2段階の確認を挟む。やめる（キャンセル）を主の見た目にして、解除は押しにくい位置に置く。
import { useNavigate } from "@tanstack/react-router";
import { useState } from "react";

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
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const navigate = useNavigate();

  const run = () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    void fetch(`/api/characters/${encodeURIComponent(characterId)}`, { method: "DELETE" })
      .then(async (res) => {
        if (!res.ok) {
          const body = (await res.json().catch(() => null)) as { message?: string } | null;
          throw new Error(body?.message ?? "解除できませんでした。");
        }
        setConfirming(false);
        if (onDeleted) {
          onDeleted();
          return;
        }
        await navigate({ to: "/my" });
      })
      .catch((cause: unknown) =>
        setError(cause instanceof Error ? cause.message : "削除できませんでした。"),
      )
      .finally(() => setBusy(false));
  };

  if (!confirming) {
    return (
      <button type="button" className="v2-profile-delete-entry" onClick={() => setConfirming(true)}>
        {label ?? "このキャラを解除する"}
      </button>
    );
  }
  return (
    <div className="v2-profile-delete-confirm" role="alertdialog" aria-label="キャラの解除の確認">
      <p>{name} を解除します。会話・記憶・画像が全部消えて、元には戻りません。</p>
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
    <CharacterDeleteButton characterId={characterId} name={name ?? "この子"} />
  </>
);
