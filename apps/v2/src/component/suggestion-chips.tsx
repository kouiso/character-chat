import { useEffect, useState } from "react";

import { fetchSuggestions } from "../lib/suggest";
import { TalkIcon } from "./talk-icon";

// RIT-203: 次の発話候補チップ。板の決めどおり、返事が届くたびに自動で用意する
//（トレイの「返事の候補」で切った時は出さん）。選んだ文は親の送信経路へ渡す。
// #359 の物語の分かれ道も同じ出し方なので、文言と取り込み口だけ差し替えられる形にする。

export type SuggestionChipsProps = {
  characterId: string;
  // 会話は最初の送信で初めてサーバへ作られるので、値は描画のたび最新を渡す。
  conversationId: string | null;
  disabled: boolean;
  // 返事が進む・枝で差し替わるたび変わる値。変わったら候補を取り直す。
  version: string;
  enabled: boolean;
  onPick: (text: string) => void;
  fetchItems?: (
    characterId: string,
    conversationId: string,
    signal: AbortSignal,
  ) => Promise<string[]>;
  failureText?: string;
  closeLabel?: string;
  // 分かれ道が出ている間だけ通常の候補チップを隠すため、親へ占有状態を返す。
  onActiveChange?: (active: boolean) => void;
};

type ItemsState = { items: string[]; version: string } | null;

// 取得中も分かれ道を先に出す約束なので、結果が空・失敗・閉じ済みと決まるまでは占有する。
const isActive = (
  enabled: boolean,
  failed: boolean,
  dismissedAt: string | null,
  version: string,
  items: ItemsState,
) => {
  if (!enabled || failed || dismissedAt === version) return false;
  return items === null || items.version !== version || items.items.length > 0;
};

const visibleItems = (
  items: ItemsState,
  version: string,
  dismissedAt: string | null,
): string[] | null => {
  if (items === null || items.version !== version || dismissedAt === version) return null;
  return items.items.length > 0 ? items.items : null;
};

const FailedLine = ({ failureText, onRetry }: { failureText: string; onRetry: () => void }) => (
  // 板 TalkError「返事の候補を出せなかった時」。失敗は流れの中の静かな 1 行。
  <div className="v2-suggestions v2-suggestions-failed">
    <span>{failureText}</span>
    <button type="button" onClick={onRetry}>
      もう一度
    </button>
  </div>
);

const OptionButtons = ({
  items,
  disabled,
  closeLabel,
  version,
  onPick,
  onClose,
}: {
  items: string[];
  disabled: boolean;
  closeLabel: string;
  version: string;
  onPick: (text: string) => void;
  onClose: (version: string) => void;
}) => (
  <div className="v2-suggestions">
    {items.map((text, index) => (
      <button
        key={index}
        type="button"
        className="v2-suggestion-chip"
        disabled={disabled}
        onClick={() => {
          onClose(version);
          onPick(text);
        }}
      >
        {text}
      </button>
    ))}
    <button
      type="button"
      className="v2-suggestion-close"
      aria-label={closeLabel}
      onClick={() => onClose(version)}
    >
      <TalkIcon name="close" />
    </button>
  </div>
);

export const SuggestionChips = ({
  characterId,
  conversationId,
  disabled,
  version,
  enabled,
  onPick,
  fetchItems = fetchSuggestions,
  failureText = "候補を出せませんでした",
  closeLabel = "候補を閉じる",
  onActiveChange,
}: SuggestionChipsProps) => {
  // 取った候補は取った時の version と対で持つ。取った後で version が進んだ
  // （枝操作など）場合、古い場面の候補を新しい返事の下に出さんようする。
  const [suggestions, setSuggestions] = useState<ItemsState>(null);
  const [failed, setFailed] = useState(false);
  // 閉じた候補は次の返事まで出さん。version の変化で閉じた印を外す。
  const [dismissedAt, setDismissedAt] = useState<string | null>(null);
  // 「もう一度」は取り直しの回数を上げて effect をもう一度走らせる。
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!enabled) {
      setSuggestions(null);
      return;
    }
    if (!conversationId || disabled) return;
    const abort = new AbortController();
    const askedVersion = version;
    setFailed(false);
    void fetchItems(characterId, conversationId, abort.signal)
      .then((items) => {
        if (!abort.signal.aborted) setSuggestions({ items, version: askedVersion });
      })
      .catch(() => {
        if (!abort.signal.aborted) setFailed(true);
      });
    return () => abort.abort();
    // version で「返事が進んだ」だけを見る。suggestions 自体は依存に入れん。
  }, [characterId, conversationId, version, enabled, disabled, attempt, fetchItems]);

  const active = isActive(enabled, failed, dismissedAt, version, suggestions);

  useEffect(() => {
    onActiveChange?.(active);
  }, [active, onActiveChange]);

  if (!enabled) return null;
  if (failed) {
    return (
      <FailedLine
        failureText={failureText}
        onRetry={() => {
          setSuggestions(null);
          setDismissedAt(null);
          setAttempt((count) => count + 1);
        }}
      />
    );
  }

  const visible = visibleItems(suggestions, version, dismissedAt);
  if (visible === null) return null;

  return (
    <OptionButtons
      items={visible}
      disabled={disabled}
      closeLabel={closeLabel}
      version={version}
      onPick={onPick}
      onClose={(closedVersion) => {
        setSuggestions(null);
        setDismissedAt(closedVersion);
      }}
    />
  );
};
