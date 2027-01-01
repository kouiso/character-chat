// AI がおぼえた好み（板 LearnedPrefs）。おぼえた事を見て、押して書き換え、最初に戻す。
import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useRouter } from "@tanstack/react-router";

import { dayLabel } from "../lib/day-label";
import {
  EMPTY_PREFERENCE,
  fetchPreference,
  learnedMaxChars,
  parsePreference,
  patchPreference,
  resetPreference,
  type LearnedEntry,
  type LearnedKey,
  type LearnedPreference,
} from "../lib/learned-preference";
import { holdToast, showToast } from "../lib/toast";

import { ActionSheet } from "./action-sheet";
import { ConfirmSheet } from "./confirm-sheet";
import { LearnedPreferenceSheet, PREFERENCE_NAMES } from "./learned-preference-sheet";

import "./learned-preference-screen.css";

const SECTIONS: { title: string; keys: LearnedKey[] }[] = [
  { title: "あなたのこと", keys: ["callName", "persona"] },
  { title: "出会う", keys: ["likedTags", "avoidedTags", "scenes"] },
  { title: "声", keys: ["voice"] },
];
const LEARNED_ROWS = SECTIONS.flatMap((section) => section.keys);

// 声は覚える前でも既定の声で鳴るので、その名前を出す
const DEFAULT_VOICE: LearnedEntry = { value: "落ち着いた", source: "default", updatedAt: null };

const sourceLabel = (key: LearnedKey, entry: LearnedEntry): string => {
  if (entry.source === "manual") return "自分で書いた";
  if (entry.source === "default") return "最初のまま";
  if (entry.source === "meet") {
    return key === "avoidedTags" ? "飛ばすから" : "話す・とっておくから";
  }
  const aboutUser = key === "callName" || key === "persona";
  return aboutUser && entry.updatedAt !== null
    ? `${dayLabel(entry.updatedAt)}の会話から`
    : "会話から";
};

const Chevron = () => (
  <svg className="v2-pref-chevron" viewBox="0 0 24 24" aria-hidden="true">
    <path d="M9 5l7 7-7 7" />
  </svg>
);

const BackLink = () => {
  const router = useRouter();
  return (
    <Link
      to="/my"
      aria-label="戻る"
      className="v2-pref-icon-button"
      onClick={(event) => {
        // マイからも設定からも入るので、来た所があればそこへ戻る
        if (!router.history.canGoBack()) return;
        event.preventDefault();
        router.history.back();
      }}
    >
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path d="M15 5l-7 7 7 7" />
      </svg>
    </Link>
  );
};

const PreferenceRow = ({
  name,
  note,
  value,
  busy,
  onOpen,
}: {
  name: string;
  note: string;
  value: string;
  busy: boolean;
  onOpen: () => void;
}) => (
  <button
    type="button"
    aria-label={`${name}を書き換える`}
    className="v2-pref-row"
    disabled={busy}
    onClick={onOpen}
  >
    <span className="v2-pref-row-body">
      <span className="v2-pref-row-note">{note}</span>
      <span className="v2-pref-row-value">{value}</span>
    </span>
    <Chevron />
  </button>
);

const PreferenceList = ({
  preference,
  busy,
  onOpen,
}: {
  preference: LearnedPreference;
  busy: boolean;
  onOpen: (key: LearnedKey) => void;
}) => {
  const learned = SECTIONS.flatMap((section) => section.keys).some(
    (key) => key !== "voice" && preference[key] !== null,
  );
  return (
    <div className="v2-pref-body">
      <p className="v2-pref-lead">
        {learned
          ? "会話と出会うから、AI がおぼえた事です。"
          : "話していくうちに、AI がおぼえていきます。"}
        <br />
        {learned
          ? "違っていたら、押して書き換えられます。"
          : "先に自分で書いておくこともできます。"}
      </p>
      {SECTIONS.map((section) => (
        <section key={section.title} className="v2-pref-section">
          <h2>{section.title}</h2>
          <div className="v2-pref-card">
            {section.keys.map((key) => {
              const entry = preference[key] ?? (key === "voice" ? DEFAULT_VOICE : null);
              const name = PREFERENCE_NAMES[key];
              return (
                <PreferenceRow
                  key={key}
                  name={name}
                  note={entry ? `${name} ・ ${sourceLabel(key, entry)}` : name}
                  value={entry?.value ?? "まだ、おぼえていません"}
                  busy={busy}
                  onOpen={() => onOpen(key)}
                />
              );
            })}
          </div>
        </section>
      ))}
      <Link to="/settings" className="v2-pref-settings">
        <span>返事の長さと文体は設定へ</span>
        <Chevron />
      </Link>
    </div>
  );
};

// 最初に戻すと、もう一度の印（板の回る矢印）
const RetryIcon = () => (
  <svg viewBox="0 0 24 24" aria-hidden="true">
    <path d="M20 11a8 8 0 1 0-2.3 6.3" />
    <path d="M20 5v6h-6" />
  </svg>
);

const ResetSheet = ({ onClose, onDone }: { onClose: () => void; onDone: () => void }) => {
  const [phase, setPhase] = useState<"ask" | "busy" | "failed">("ask");
  const running = useRef(false);
  const run = async () => {
    if (running.current) return;
    running.current = true;
    setPhase("busy");
    try {
      await resetPreference();
      onDone();
    } catch {
      setPhase("failed");
    } finally {
      running.current = false;
    }
  };
  return (
    <ConfirmSheet
      title="おぼえた好みを最初に戻しますか？"
      busy={phase === "busy"}
      onDismiss={onClose}
      actions={
        <>
          <button
            type="button"
            className="v2-confirm-cancel"
            disabled={phase === "busy"}
            onClick={onClose}
          >
            やめる
          </button>
          <button
            type="button"
            className="v2-confirm-delete"
            disabled={phase === "busy"}
            onClick={() => void run()}
          >
            {phase !== "busy" && <RetryIcon />}
            {phase === "busy"
              ? "最初に戻しています"
              : phase === "failed"
                ? "もう一度"
                : "最初に戻す"}
          </button>
        </>
      }
    >
      <p className="v2-confirm-body">
        <span>AI がおぼえた事が消えます。</span>
        <span>会話と記憶は残ります。</span>
        <span>元に戻せません。</span>
      </p>
      {phase === "failed" && (
        <div className="v2-confirm-failure" role="alert">
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <circle cx="12" cy="12" r="8.5" />
            <path d="M12 7.5v5.5M12 16v.5" />
          </svg>
          <span>
            <span>おぼえた好みを最初に戻せませんでした。</span>
            <span>おぼえた好みは残っています。</span>
          </span>
        </div>
      )}
    </ConfirmSheet>
  );
};

type Load =
  | { status: "loading" }
  | { status: "failed" }
  | { status: "ready"; preference: LearnedPreference };

type Overlay = { type: "edit"; key: LearnedKey } | { type: "more" } | { type: "reset" } | null;

// 板の骨組み。前置き 2 行と、見出しと器の組を 2 つ
const LoadingCards = () => (
  <div className="v2-pref-body v2-pref-loading" role="status" aria-label="読み込んでいます">
    <span className="v2-pref-skeleton lead" />
    <span className="v2-pref-skeleton lead-second" />
    <span className="v2-pref-skeleton-gap" />
    <span className="v2-pref-skeleton heading" />
    <span className="v2-pref-skeleton card" />
    <span className="v2-pref-skeleton heading-second" />
    <span className="v2-pref-skeleton card-large" />
  </div>
);

const LoadError = ({ onRetry }: { onRetry: () => void }) => (
  <div className="v2-pref-body v2-pref-load-error">
    <div className="v2-pref-error" role="alert">
      <span className="v2-pref-error-message">
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <circle cx="12" cy="12" r="8.5" />
          <path d="M12 7.5v5.5M12 16v.5" />
        </svg>
        <span>好みを読み込めませんでした。</span>
      </span>
      <button type="button" className="v2-pref-retry" onClick={onRetry}>
        <RetryIcon />
        もう一度
      </button>
    </div>
  </div>
);

// 読めるまでと、読めなかった時
const NotReady = ({ status, onRetry }: { status: Load["status"]; onRetry: () => void }) => {
  if (status === "loading") return <LoadingCards />;
  return status === "failed" ? <LoadError onRetry={onRetry} /> : null;
};

const Header = ({ onMore, busy }: { onMore?: () => void; busy: boolean }) => (
  <header className="v2-pref-header">
    <BackLink />
    <h1>AI がおぼえた好み</h1>
    {onMore && (
      <button
        type="button"
        aria-label="もっと（最初に戻す）"
        className="v2-pref-icon-button subtle"
        disabled={busy}
        onClick={onMore}
      >
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <circle cx="6" cy="12" r="1.1" />
          <circle cx="12" cy="12" r="1.1" />
          <circle cx="18" cy="12" r="1.1" />
        </svg>
      </button>
    )}
  </header>
);

// 「…」のシートと、その先の確かめ
const ResetFlow = ({
  overlay,
  onChange,
  onDone,
}: {
  overlay: Overlay;
  onChange: (overlay: Overlay) => void;
  onDone: () => void;
}) => (
  <>
    {overlay?.type === "more" && (
      <ActionSheet
        title="AI がおぼえた好み"
        closeLabel="操作を閉じる"
        onClose={() => onChange(null)}
      >
        <div className="v2-pref-card">
          <button
            type="button"
            className="v2-pref-reset-row"
            onClick={() => onChange({ type: "reset" })}
          >
            <RetryIcon />
            <span>おぼえた好みを最初に戻す</span>
          </button>
        </div>
      </ActionSheet>
    )}
    {overlay?.type === "reset" && <ResetSheet onClose={() => onChange(null)} onDone={onDone} />}
  </>
);

// 前の札が空なら出会うの札として返す。手で空にした時と同じ送り方だと、数え始めが今になる
const undoSource = (key: LearnedKey, before: LearnedEntry | null): "talk" | "meet" | "manual" => {
  if (!before) return key === "likedTags" ? "meet" : "manual";
  return before.source === "default" ? "manual" : before.source;
};

// 読めた好みと、書き換えた後の扱い
const usePreference = () => {
  const [load, setLoad] = useState<Load>({ status: "loading" });

  const reload = useCallback(async () => {
    setLoad({ status: "loading" });
    try {
      setLoad({ status: "ready", preference: await fetchPreference() });
    } catch {
      setLoad({ status: "failed" });
    }
  }, []);
  useEffect(() => void reload(), [reload]);

  // 送った書き戻しは止められないので、終わるまで次の書き込みを始めさせない
  const [undoing, setUndoing] = useState(false);

  const replace = (key: LearnedKey, entry: LearnedEntry | null) =>
    setLoad((current) =>
      current.status === "ready"
        ? { status: "ready", preference: { ...current.preference, [key]: entry } }
        : current,
    );

  const undo = async (key: LearnedKey, before: LearnedEntry | null) => {
    setUndoing(true);
    try {
      const source = undoSource(key, before);
      const response = await patchPreference(
        key,
        before?.value ?? "",
        source,
        before?.updatedAt ?? undefined,
      );
      // 消した記憶の行などは戻らないので、送った値でなくサーバーに残った値を出す
      replace(key, (await parsePreference(response))[key]);
    } catch {
      showToast({ text: `${PREFERENCE_NAMES[key]}を保存できませんでした。` });
    } finally {
      setUndoing(false);
    }
  };

  const saved = (key: LearnedKey, before: LearnedEntry | null, value: string) => {
    replace(key, value ? { value, source: "manual", updatedAt: Date.now() } : null);
    // 上限より長い前の値は保存の口が受けんので、「元に戻す」を出さん
    const restorable = !before || [...before.value].length <= learnedMaxChars(key);
    showToast({
      text: `${PREFERENCE_NAMES[key]}を書き換えました`,
      action: restorable ? { label: "元に戻す", run: () => void undo(key, before) } : undefined,
    });
  };

  const cleared = () => {
    // 手で書いた項目は消えないので、画面にも残す
    setLoad((current) => {
      const preference = { ...EMPTY_PREFERENCE };
      if (current.status === "ready") {
        for (const key of LEARNED_ROWS) {
          const entry = current.preference[key];
          if (entry?.source === "manual") preference[key] = entry;
        }
      }
      return { status: "ready", preference };
    });
    showToast({ text: "最初に戻しました" });
  };

  return { load, reload, saved, cleared, undoing };
};

export const LearnedPreferenceScreen = () => {
  const { load, reload, saved, cleared, undoing } = usePreference();
  const [overlay, setOverlay] = useState<Overlay>(null);
  const ready = load.status === "ready" ? load.preference : null;
  const covered = overlay !== null;
  useEffect(() => (covered ? holdToast() : undefined), [covered]);

  return (
    <div className="v2-pref-page">
      <Header onMore={ready ? () => setOverlay({ type: "more" }) : undefined} busy={undoing} />
      <NotReady status={load.status} onRetry={() => void reload()} />
      {ready && (
        <PreferenceList
          preference={ready}
          busy={undoing}
          onOpen={(key) => setOverlay({ type: "edit", key })}
        />
      )}
      {ready && overlay?.type === "edit" && (
        <LearnedPreferenceSheet
          field={overlay.key}
          initial={ready[overlay.key]?.value ?? ""}
          onClose={() => setOverlay(null)}
          onSaved={(value) => {
            setOverlay(null);
            saved(overlay.key, ready[overlay.key], value);
          }}
        />
      )}
      <ResetFlow
        overlay={overlay}
        onChange={setOverlay}
        onDone={() => {
          setOverlay(null);
          cleared();
        }}
      />
    </div>
  );
};
