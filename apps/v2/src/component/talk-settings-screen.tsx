// 「〈名前〉との設定」の画面（#319・板 TalkSettings の 15 状態）。声・話しかけ・静かな時間・通知・画像。
// 保存の操作は無く、押したその場で効く。
import { useEffect, useRef, useState, type ReactNode } from "react";

import { Link, useRouter } from "@tanstack/react-router";

import { useTalkSettings, type Section, type TalkSettingsEditor } from "../hook/use-talk-settings";
import { shortCharacterName } from "../lib/character-name";
import {
  clockLabel,
  idleLabel,
  minuteOfTimeInput,
  nextAtLabel,
  stepIdle,
  timeInputValue,
  type ImagePreference,
  type ProactiveSettings,
} from "../lib/talk-settings";
import { AlertIcon, RefreshIcon } from "./screen-state";
import { NoticeCard, RowSkeleton } from "./setting-state";
import { TalkIcon } from "./talk-icon";
import { TalkSheet } from "./talk-sheet";
import { IMAGE_SETTINGS_READY } from "./unfinished-features";

import "./talk-screen.css";
import "./talk-settings-screen.css";

const QUIET_DEFAULT = { startMinute: 23 * 60, endMinute: 7 * 60 };
// 読み込みの骨組みの棒の幅（板 TalkSettings）。
const SKELETON_ROWS = [
  [40, 72],
  [168, 44],
  [152, 36],
  [136, 52],
  [72, 88],
] as const;

const FREQUENCIES: ReadonlyArray<{ value: ImagePreference["imageFrequency"]; label: string }> = [
  { value: "low", label: "ひかえめ" },
  { value: "normal", label: "ふつう" },
  { value: "high", label: "たくさん" },
];

const LampIcon = () => (
  <svg
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.75"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="M9 17h6" />
    <path d="M10 20h4" />
    <path d="M8.5 14a6 6 0 1 1 7 0c-.6.5-1 1.2-1 2v1h-5v-1c0-.8-.4-1.5-1-2z" />
  </svg>
);

type Names = { full: string; short: string };

const Switch = ({
  label,
  ariaLabel,
  checked,
  onChange,
}: {
  label: ReactNode;
  ariaLabel?: string;
  checked: boolean;
  onChange: (next: boolean) => void;
}) => (
  <button
    type="button"
    role="switch"
    aria-checked={checked}
    aria-label={ariaLabel}
    className="v2-ts-row"
    onClick={() => onChange(!checked)}
  >
    <span className="v2-ts-label">{label}</span>
    <span className="v2-ts-track" aria-hidden="true">
      <span className="v2-ts-knob" />
    </span>
  </button>
);

const ValueRow = ({
  label,
  value,
  onClick,
}: {
  label: string;
  value: string;
  onClick: () => void;
}) => (
  <button type="button" className="v2-ts-row" onClick={onClick}>
    <span className="v2-ts-label">{label}</span>
    <span className="v2-ts-value">{value}</span>
    <TalkIcon name="next" />
  </button>
);

// 時刻は端末の時計の入力で選ぶ。見た目の値は板の書き方（7:00）にするため、入力は上に重ねて隠す。
const TimeRow = ({
  label,
  minute,
  onChange,
}: {
  label: string;
  minute: number;
  onChange: (next: number) => void;
}) => (
  <label className="v2-ts-row v2-ts-time">
    <span className="v2-ts-label">{label}</span>
    <span className="v2-ts-value">{clockLabel(minute)}</span>
    <TalkIcon name="next" />
    <input
      type="time"
      aria-label={label}
      value={timeInputValue(minute)}
      onClick={(event) => {
        // 重ねた入力は押しても時計が開かないブラウザがある。開けない時はそのまま入力させる。
        try {
          event.currentTarget.showPicker();
        } catch {
          event.currentTarget.focus();
        }
      }}
      onChange={(event) => {
        const next = minuteOfTimeInput(event.currentTarget.value);
        if (next !== null) onChange(next);
      }}
    />
  </label>
);

// 板 TalkSettings の減らす・増やすの絵。
const StepIcon = ({ direction }: { direction: 1 | -1 }) => (
  <svg
    width="18"
    height="18"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    {direction === 1 && <path d="M12 5v14" />}
    <path d="M5 12h14" />
  </svg>
);

const Stepper = ({
  title,
  label,
  value,
  note,
  onStep,
  onClose,
}: {
  title: string;
  label: string;
  value: string;
  note: ReactNode;
  onStep: (direction: 1 | -1) => void;
  onClose: () => void;
}) => (
  <TalkSheet title={title} onClose={onClose} closeLabel={`${title}を閉じる`}>
    <div className="v2-ts-stepper">
      <span className="v2-ts-stepper-label">{label}</span>
      <div className="v2-ts-stepper-box">
        <button type="button" aria-label="減らす" onClick={() => onStep(-1)}>
          <StepIcon direction={-1} />
        </button>
        <span aria-live="polite">{value}</span>
        <button type="button" aria-label="増やす" onClick={() => onStep(1)}>
          <StepIcon direction={1} />
        </button>
      </div>
    </div>
    <p className="v2-ts-note">{note}</p>
  </TalkSheet>
);

const AskSheet = ({
  name,
  onLater,
  onAllow,
}: {
  name: string;
  onLater: () => void;
  onAllow: () => void;
}) => {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, []);
  return (
    <dialog
      ref={ref}
      className="v2-talk-sheet v2-ts-ask"
      role="alertdialog"
      aria-labelledby="talk-settings-ask"
      onCancel={onLater}
    >
      <div className="v2-talk-sheet-content">
        <div className="v2-talk-handle" aria-hidden="true" />
        <h2 id="talk-settings-ask">通知を許可しますか？</h2>
        <p>
          許可すると、アプリを閉じていても{name}
          のことばが届きます。許可しなくても、開いている間は届きます。
        </p>
        <div className="v2-ts-ask-actions">
          <button type="button" className="v2-ts-later" onClick={onLater}>
            あとで
          </button>
          <button type="button" className="v2-ts-allow" onClick={onAllow}>
            通知を許可する
          </button>
        </div>
      </div>
    </dialog>
  );
};

const RetryButton = ({ onClick }: { onClick: () => void }) => (
  <button type="button" className="v2-ts-retry" onClick={onClick}>
    <RefreshIcon />
    <span>もう一度</span>
  </button>
);

const SaveFailed = ({ editor, section }: { editor: TalkSettingsEditor; section: Section }) => {
  const failure = editor.failures[section];
  if (!failure || failure.offline) return null;
  return (
    <>
      <div className="v2-ts-alert" role="alert">
        <AlertIcon />
        <span>保存できませんでした。前の設定のままです。</span>
      </div>
      <div>
        <RetryButton onClick={failure.retry} />
      </div>
    </>
  );
};

const ProactiveRows = ({
  editor,
  name,
  settings,
  nextAt,
}: {
  editor: TalkSettingsEditor;
  name: Names;
  settings: ProactiveSettings;
  nextAt: number | null;
}) => {
  const none = settings.dailyLimit === 0;
  return (
    <>
      <ValueRow
        label="1 日に話しかける回数"
        value={`${settings.dailyLimit} 通`}
        onClick={() => editor.openSheet("count")}
      />
      <ValueRow
        label="話してから待つ時間"
        value={idleLabel(settings.idleMinutes)}
        onClick={() => editor.openSheet("idle")}
      />
      <div className="v2-ts-row">
        <span className="v2-ts-label">次の予定</span>
        <span className="v2-ts-value">
          {none || nextAt === null ? "ありません" : nextAtLabel(nextAt)}
        </span>
      </div>
      {editor.sheet === "count" && (
        <Stepper
          title="1 日に話しかける回数"
          label="回数"
          value={`${settings.dailyLimit} 通`}
          onStep={(direction) => {
            const dailyLimit = Math.min(24, Math.max(0, settings.dailyLimit + direction));
            if (dailyLimit !== settings.dailyLimit) editor.saveSettings({ dailyLimit });
          }}
          onClose={editor.closeSheet}
          note={
            <>
              変えると、すぐに効きます。
              <br />0 通にすると、{name.short}からは話しかけません。
            </>
          }
        />
      )}
      {editor.sheet === "idle" && (
        <Stepper
          title="話してから待つ時間"
          label="時間"
          value={idleLabel(settings.idleMinutes)}
          onStep={(direction) => {
            const idleMinutes = stepIdle(settings.idleMinutes, direction);
            if (idleMinutes !== settings.idleMinutes) editor.saveSettings({ idleMinutes });
          }}
          onClose={editor.closeSheet}
          note="変えると、すぐに効きます。"
        />
      )}
    </>
  );
};

const Proactive = ({
  editor,
  name,
  settings,
  nextAt,
}: {
  editor: TalkSettingsEditor;
  name: Names;
  settings: ProactiveSettings | null;
  nextAt: number | null;
}) => {
  const enabled = settings?.enabled === true;
  return (
    <>
      <div className="v2-ts-card">
        <Switch
          ariaLabel={`${name.full}から話しかける`}
          label={
            <>
              <span className="v2-ts-name">{name.full}</span>
              <span>から話しかける</span>
            </>
          }
          checked={enabled}
          onChange={(next) => editor.saveSettings({ enabled: next })}
        />
        {settings && enabled && (
          <ProactiveRows editor={editor} name={name} settings={settings} nextAt={nextAt} />
        )}
      </div>
      <p className="v2-ts-note">
        {!enabled ? (
          <>
            入れると、しばらく話していない時などに、
            <br />
            {name.short}からひとこと届きます。
          </>
        ) : settings.dailyLimit === 0 ? (
          `0 通にしているので、${name.short}からは話しかけません。`
        ) : (
          <>
            しばらく話していない時や、前の話を思い出した時に、{name.short}からひとこと届きます。
            <br />
            届いたことばは、いちばん新しい会話に残ります。
          </>
        )}
      </p>
    </>
  );
};

const QuietHours = ({
  editor,
  name,
  settings,
}: {
  editor: TalkSettingsEditor;
  name: Names;
  settings: ProactiveSettings;
}) => {
  // はじめとおわりが同じ間は保存せず、選んだ値だけを画面に持つ。
  const [draft, setDraft] = useState<ProactiveSettings["quietHours"]>(null);
  const quiet = draft ?? settings.quietHours;
  const change = (next: NonNullable<ProactiveSettings["quietHours"]>) => {
    if (next.startMinute === next.endMinute) {
      setDraft(next);
      return;
    }
    setDraft(null);
    editor.saveSettings({ quietHours: next });
  };
  return (
    <>
      <div className="v2-ts-card">
        <Switch
          label="静かな時間"
          checked={quiet !== null}
          onChange={(next) => {
            setDraft(null);
            editor.saveSettings({ quietHours: next ? QUIET_DEFAULT : null });
          }}
        />
        {quiet && (
          <>
            <TimeRow
              label="はじめ"
              minute={quiet.startMinute}
              onChange={(startMinute) => change({ ...quiet, startMinute })}
            />
            <TimeRow
              label="おわり"
              minute={quiet.endMinute}
              onChange={(endMinute) => change({ ...quiet, endMinute })}
            />
          </>
        )}
      </div>
      {draft ? (
        <div className="v2-ts-alert" role="alert">
          <AlertIcon />
          <span>はじめとおわりは、別の時刻にしてください。</span>
        </div>
      ) : (
        quiet && <p className="v2-ts-note">この時間は、{name.short}から話しかけません。</p>
      )}
    </>
  );
};

const NotificationCard = ({ editor }: { editor: TalkSettingsEditor }) => {
  if (editor.permission === "unsupported") {
    return (
      <div className="v2-ts-card v2-ts-text">
        <span>ここでは通知を使えません。</span>
        <span>開いている間だけ届きます。</span>
      </div>
    );
  }
  if (editor.permission === "denied") {
    return (
      <div className="v2-ts-failure">
        <NoticeCard
          title="通知が止められています。"
          note="スマホの設定で許可すると、届きます。"
          onRetry={editor.retryPermission}
        />
      </div>
    );
  }
  if (editor.permission !== "granted") {
    return (
      <div className="v2-ts-card">
        <button type="button" className="v2-ts-row" onClick={editor.allow}>
          <span className="v2-ts-label">通知を許可する</span>
        </button>
      </div>
    );
  }
  return (
    <>
      <div className="v2-ts-card">
        <div className="v2-ts-row">通知を許可しています</div>
        {editor.pushFailed ? (
          <div className="v2-ts-text" role="status">
            <span>いまは通知を送れません。</span>
            <span>開いている間だけ届きます。</span>
          </div>
        ) : (
          editor.hideText && (
            <div className="v2-ts-text">
              <span className="v2-ts-sub">届く通知の見本</span>
              <div className="v2-ts-sample">
                <LampIcon />
                <span className="v2-ts-sample-text">
                  <strong>燈</strong>
                  <span>新しいメッセージがあります</span>
                </span>
              </div>
            </div>
          )
        )}
      </div>
      {!editor.pushFailed && editor.hideText && (
        <p className="v2-ts-note">
          ロック画面には、名前も文も出ません。
          <br />
          通知を押すと、その会話がひらきます。
        </p>
      )}
    </>
  );
};

const Images = ({
  editor,
  preference,
}: {
  editor: TalkSettingsEditor;
  preference: ImagePreference;
}) => {
  const index = FREQUENCIES.findIndex((entry) => entry.value === preference.imageFrequency);
  const current = FREQUENCIES[index]?.label;
  const fill: React.CSSProperties & { "--v2-ts-fill": string } = {
    "--v2-ts-fill": `${(index / (FREQUENCIES.length - 1)) * 100}%`,
  };
  return (
    <>
      <h2 className="v2-ts-section">画像</h2>
      <div className="v2-ts-card">
        <Switch
          label="会話に画像を混ぜる"
          checked={preference.imageMix}
          onChange={(imageMix) => editor.savePreference({ imageMix })}
        />
        {preference.imageMix && (
          <div className="v2-ts-slider">
            <span className="v2-ts-slider-head" aria-hidden="true">
              <span>画像の頻度</span>
              <span>{current}</span>
            </span>
            <input
              type="range"
              aria-label="画像の頻度"
              aria-valuetext={current}
              min={1}
              max={FREQUENCIES.length}
              value={index + 1}
              style={fill}
              onChange={(event) => {
                const next = FREQUENCIES[Number(event.currentTarget.value) - 1];
                if (next) editor.savePreference({ imageFrequency: next.value });
              }}
            />
            <span className="v2-ts-slider-ends" aria-hidden="true">
              <span>ひかえめ</span>
              <span>たくさん</span>
            </span>
          </div>
        )}
      </div>
      <p className="v2-ts-note">切ると、ことばだけになります。</p>
      <SaveFailed editor={editor} section="image" />
    </>
  );
};

const Body = ({
  editor,
  characterId,
  name,
}: {
  editor: TalkSettingsEditor;
  characterId: string;
  name: Names;
}) => {
  if (editor.loadFailed) {
    return (
      <div className="v2-ts-failure">
        <NoticeCard title="設定を読み込めませんでした。" onRetry={editor.reload} />
      </div>
    );
  }
  if (!editor.data) {
    return <RowSkeleton rows={SKELETON_ROWS} />;
  }
  const { settings, nextAt, preference } = editor.data;
  // オフラインの札は 1 枚にまとめ、「もう一度」で失敗した欄を全部送り直す。
  const offline = Object.values(editor.failures).filter((failure) => failure?.offline);
  return (
    <>
      {offline.length > 0 && (
        <div className="v2-ts-failure">
          <NoticeCard
            title="オフラインです。"
            note="前の設定のままです。"
            onRetry={() => offline.forEach((failure) => failure?.retry())}
          />
        </div>
      )}
      <div className="v2-ts-card">
        <Link to="/characters/$id/voice" params={{ id: characterId }} className="v2-ts-row">
          <span className="v2-ts-label">声</span>
          <span className="v2-ts-value">{editor.voiceLabel}</span>
          <TalkIcon name="next" />
        </Link>
      </div>
      <Proactive editor={editor} name={name} settings={settings} nextAt={nextAt} />
      <SaveFailed editor={editor} section="proactive" />
      {settings?.enabled && <QuietHours editor={editor} name={name} settings={settings} />}
      <div className="v2-ts-section-head">
        <h2 className="v2-ts-section">通知</h2>
        <Link to="/notifications" className="v2-ts-section-link">
          <span>通知の設定</span>
          <TalkIcon name="next" />
        </Link>
      </div>
      <NotificationCard editor={editor} />
      {IMAGE_SETTINGS_READY && <Images editor={editor} preference={preference} />}
    </>
  );
};

export const TalkSettingsScreen = ({
  characterId,
  characterName,
}: {
  characterId: string;
  characterName: string;
}) => {
  const router = useRouter();
  const editor = useTalkSettings(characterId);
  const name = { full: characterName, short: shortCharacterName(characterName) };
  // 履歴が無い時（直接開いた時）は、その子との会話へ戻す。
  const back = () => {
    if (router.history.canGoBack()) {
      router.history.back();
      return;
    }
    void router.navigate({ to: "/chat/$id", params: { id: characterId } });
  };
  return (
    <main className="v2-ts-page">
      <header className="v2-ts-header">
        <button type="button" className="v2-ts-back" aria-label="戻る" onClick={back}>
          <TalkIcon name="back" />
        </button>
        <h1 className="v2-ts-title" aria-label={`${characterName}との設定`}>
          <span className="v2-ts-name">{characterName}</span>
          <span>との設定</span>
        </h1>
      </header>
      <div className="v2-ts-body">
        <Body editor={editor} characterId={characterId} name={name} />
      </div>
      {editor.asking && (
        <AskSheet name={name.short} onLater={editor.closeAsk} onAllow={editor.allow} />
      )}
    </main>
  );
};
