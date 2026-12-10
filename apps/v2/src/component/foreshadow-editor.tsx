import { useEffect, useState } from "react";

import {
  FORESHADOW_CONDITION_MAX,
  FORESHADOW_HINT_MAX,
  FORESHADOW_LIMIT,
  FORESHADOW_REVEAL_MAX,
} from "@v2/db/foreshadow-limits";

import {
  createStoryForeshadow,
  deleteStoryForeshadow,
  loadStoryForeshadows,
  updateStoryForeshadow,
  ForeshadowRequestError,
  type ForeshadowInput,
  type StoryForeshadow,
} from "../lib/foreshadows";

const emptyInput: ForeshadowInput = { hint: "", condition: "", reveal: "" };

const errorText = (error: unknown) => {
  if (error instanceof ForeshadowRequestError) {
    if (error.code === "limit_reached") return `伏線は${FORESHADOW_LIMIT}件までです。`;
    if (error.code === "conflict") {
      return "他の編集と重なったため保存できませんでした。いったん読み込み直してください。";
    }
  }
  return "保存できませんでした。入力と通信状態を確かめてください。";
};

const ForeshadowFields = ({
  value,
  disabled = false,
  onChange,
}: {
  value: ForeshadowInput;
  disabled?: boolean;
  onChange: (value: ForeshadowInput) => void;
}) => (
  <>
    <label>
      匂わせ
      <input
        value={value.hint}
        disabled={disabled}
        maxLength={FORESHADOW_HINT_MAX}
        onChange={(event) => onChange({ ...value, hint: event.target.value })}
      />
    </label>
    <label>
      解放の条件
      <textarea
        value={value.condition}
        disabled={disabled}
        maxLength={FORESHADOW_CONDITION_MAX}
        rows={2}
        onChange={(event) => onChange({ ...value, condition: event.target.value })}
      />
    </label>
    <label>
      明かす内容
      <textarea
        value={value.reveal}
        disabled={disabled}
        maxLength={FORESHADOW_REVEAL_MAX}
        rows={3}
        onChange={(event) => onChange({ ...value, reveal: event.target.value })}
      />
    </label>
  </>
);

const sameInput = (row: StoryForeshadow, input: ForeshadowInput) =>
  row.hint === input.hint && row.condition === input.condition && row.reveal === input.reveal;

const ForeshadowRow = ({
  storyId,
  row,
  disabled,
  run,
}: {
  storyId: string;
  row: StoryForeshadow;
  disabled: boolean;
  run: (fn: () => Promise<void>) => void;
}) => {
  const [input, setInput] = useState<ForeshadowInput>({
    hint: row.hint,
    condition: row.condition,
    reveal: row.reveal,
  });
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const changed = !sameInput(row, input);
  return (
    <article className="v2-foreshadow-row">
      <ForeshadowFields value={input} disabled={disabled} onChange={setInput} />
      <div className="v2-foreshadow-actions">
        <button
          type="button"
          disabled={disabled || !changed}
          onClick={() =>
            run(async () => {
              await updateStoryForeshadow(storyId, row, input);
            })
          }
        >
          保存
        </button>
        <button
          type="button"
          className="v2-danger"
          disabled={disabled}
          onClick={() => {
            if (!confirmingDelete) {
              setConfirmingDelete(true);
              return;
            }
            run(async () => {
              await deleteStoryForeshadow(storyId, row);
            });
          }}
        >
          {confirmingDelete ? "本当に削除" : "削除"}
        </button>
      </div>
    </article>
  );
};

// ストーリー編集画面の伏線一覧。追加・編集・削除を同じ場所に寄せ、
// 編集済みの並びと会話画面の解放状態を別の責務に分ける。
export const ForeshadowEditor = ({ storyId }: { storyId: string }) => {
  const [rows, setRows] = useState<StoryForeshadow[] | null>(null);
  const [input, setInput] = useState<ForeshadowInput>(emptyInput);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    void loadStoryForeshadows(storyId)
      .then((loaded) => {
        if (active) setRows(loaded);
      })
      .catch(() => {
        if (active) setError("伏線を読み込めませんでした。");
      });
    return () => {
      active = false;
    };
  }, [storyId]);

  const reload = async () => setRows(await loadStoryForeshadows(storyId));
  const run = (fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    void fn()
      .then(reload)
      .catch((error: unknown) => setError(errorText(error)))
      .finally(() => setBusy(false));
  };

  const create = () =>
    run(async () => {
      await createStoryForeshadow(storyId, input);
      setInput(emptyInput);
    });

  return (
    <section className="v2-foreshadow-editor">
      <h2>伏線</h2>
      <p>匂わせと解放の条件、解放された時に明かす内容を編集します。</p>
      <div className="v2-foreshadow-new">
        <h3>追加</h3>
        <ForeshadowFields value={input} disabled={busy} onChange={setInput} />
        <button
          type="button"
          disabled={busy || !input.hint.trim() || !input.condition.trim() || !input.reveal.trim()}
          onClick={create}
        >
          伏線を追加
        </button>
      </div>
      {error && <p role="alert">{error}</p>}
      {rows === null ? (
        !error && <p>読み込み中…</p>
      ) : rows.length === 0 ? (
        <p>伏線はまだありません。</p>
      ) : (
        <>
          <h3>
            一覧（{rows.length}/{FORESHADOW_LIMIT}）
          </h3>
          {rows.map((row) => (
            <ForeshadowRow
              key={`${row.id}:${row.updatedAt}`}
              storyId={storyId}
              row={row}
              disabled={busy}
              run={run}
            />
          ))}
        </>
      )}
    </section>
  );
};
