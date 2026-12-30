// 「〈名前〉 の声」の画面（RIT-210、板 Voice の 13 状態）。5 つの声の種類と 3 本の 5 段のつまみを選び、
// 試し聞きで確かめてから保存する。選んでいる間は保存した値を変えない。
import { useEffect, useRef, useState } from "react";

import {
  useVoiceEditor,
  type PreviewState,
  type SaveState,
  type VoiceEditor,
} from "../hook/use-voice-editor";
import { VOICE_TYPE_LABELS, VOICE_TYPES, type VoiceChoice } from "../lib/voice";
import { RefreshIcon } from "./screen-state";
import { NoticeCard, RowSkeleton } from "./setting-state";
import { TalkIcon } from "./talk-icon";

import "./voice-screen.css";

type StepKey = "speedStep" | "pitchStep" | "intonationStep";

const SLIDERS: Array<{ key: StepKey; label: string; steps: readonly string[] }> = [
  {
    key: "speedStep",
    label: "話す速さ",
    steps: ["ゆっくり", "ややゆっくり", "ふつう", "ややはやい", "はやい"],
  },
  {
    key: "pitchStep",
    label: "声の高さ",
    steps: ["低い", "やや低い", "ふつう", "やや高い", "高い"],
  },
  {
    key: "intonationStep",
    label: "抑揚",
    steps: ["おさえめ", "ややおさえめ", "ふつう", "ややゆたか", "ゆたか"],
  },
];

// 読み込みの骨組みの棒の幅（板 Voice）。
const SKELETON_ROWS = [
  [88, 20],
  [104, 20],
  [72, 20],
  [56, 20],
  [88, 20],
] as const;

const CheckIcon = () => (
  <svg
    width="20"
    height="20"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="M5 12.5l4.5 4.5L19 7.5" />
  </svg>
);

const VoiceTypeList = ({
  value,
  disabled,
  onChange,
}: {
  value: VoiceChoice["voiceType"];
  disabled: boolean;
  onChange: (next: VoiceChoice["voiceType"]) => void;
}) => (
  <div className="v2-voice-types" role="radiogroup" aria-label="声の種類">
    {VOICE_TYPES.map((type) => (
      <button
        key={type}
        type="button"
        role="radio"
        aria-checked={value === type}
        className="v2-voice-type"
        disabled={disabled}
        onClick={() => onChange(type)}
      >
        <span>{VOICE_TYPE_LABELS[type]}</span>
        {value === type && (
          <span className="v2-voice-type-check">
            <CheckIcon />
          </span>
        )}
      </button>
    ))}
  </div>
);

const StepSlider = ({
  label,
  steps,
  value,
  disabled,
  onChange,
}: {
  label: string;
  steps: readonly string[];
  value: number;
  disabled: boolean;
  onChange: (next: number) => void;
}) => (
  <div className="v2-voice-slider">
    <span className="v2-voice-slider-head" aria-hidden="true">
      <span>{label}</span>
      <span>{steps[value - 1]}</span>
    </span>
    <input
      type="range"
      disabled={disabled}
      aria-label={label}
      min={1}
      max={5}
      step={1}
      value={value}
      aria-valuetext={steps[value - 1]}
      style={{ "--v2-voice-fill": `${((value - 1) / 4) * 100}%` } as React.CSSProperties}
      onChange={(event) => onChange(Number(event.currentTarget.value))}
    />
    <span className="v2-voice-slider-ends" aria-hidden="true">
      <span>{steps[0]}</span>
      <span>{steps[4]}</span>
    </span>
  </div>
);

const BackButton = ({ onBack }: { onBack: () => void }) => (
  <button type="button" className="v2-voice-icon-button" aria-label="戻る" onClick={onBack}>
    <TalkIcon name="back" />
  </button>
);

const Header = ({ name, onBack }: { name: string; onBack: () => void }) => (
  <header className="v2-voice-header">
    <BackButton onBack={onBack} />
    <h1 className="v2-voice-title">
      <span className="v2-voice-title-name">{name}</span>
      <span> の声</span>
    </h1>
  </header>
);

// ボタンの列の上の知らせ。試し聞き・保存の失敗・通信の無い時。
const Notice = ({ preview, save }: { preview: PreviewState; save: SaveState }) => {
  if (save === "offline" || preview === "offline") {
    return (
      <div className="v2-voice-alert">
        <NoticeCard
          title="オフラインです。"
          note={
            <>
              入れた内容は残っています。
              <br />
              つながったら、もう一度保存できます。
            </>
          }
        />
      </div>
    );
  }
  if (save === "failed") {
    return (
      <div className="v2-voice-alert">
        <NoticeCard title="声を保存できませんでした。" note="入れた内容は残っています。" />
      </div>
    );
  }
  if (preview === "failed") {
    return (
      <div className="v2-voice-alert">
        <NoticeCard title="声を出せませんでした。" />
      </div>
    );
  }
  if (preview === "idle") return null;
  // ここへ来る preview は待つ・鳴っているの 3 つ。
  return (
    <div className="v2-voice-notice" role="status">
      {preview === "playing" ? (
        <span className="v2-voice-notice-icon">
          <TalkIcon name="speaker" />
        </span>
      ) : (
        <span className="v2-voice-dots" aria-hidden="true">
          <span />
          <span />
          <span />
        </span>
      )}
      <span className="v2-voice-notice-text">
        <span>{preview === "playing" ? "いまの設定で読み上げています" : "声を用意しています"}</span>
        {preview === "slow" && (
          <span className="v2-voice-notice-sub">少し時間がかかっています</span>
        )}
      </span>
    </div>
  );
};

const LoadingOrError = ({ editor }: { editor: VoiceEditor }) => (
  <div className="v2-voice-load">
    {editor.load === "error" ? (
      <NoticeCard title="声の設定を読み込めませんでした。" onRetry={editor.reload} />
    ) : (
      <RowSkeleton rows={SKELETON_ROWS} />
    )}
  </div>
);

const StopIcon = () => (
  <svg
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.75"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <rect x="7" y="7" width="10" height="10" rx="2" />
  </svg>
);

const PreviewButton = ({ editor }: { editor: VoiceEditor }) => {
  const previewing =
    editor.preview === "waiting" || editor.preview === "slow" || editor.preview === "playing";
  if (previewing) {
    return (
      <button type="button" className="v2-voice-button" onClick={editor.stopPreview}>
        <StopIcon />
        止める
      </button>
    );
  }
  const failed = editor.preview === "failed";
  return (
    <button type="button" className="v2-voice-button" onClick={editor.startPreview}>
      {failed ? <RefreshIcon /> : <TalkIcon name="speaker" />}
      {failed ? "もう一度" : "試し聞き"}
    </button>
  );
};

const SAVE_LABELS: Record<SaveState, string> = {
  idle: "保存",
  saving: "保存しています",
  failed: "もう一度",
  offline: "もう一度",
};

const Actions = ({ editor }: { editor: VoiceEditor }) => (
  <>
    <Notice preview={editor.preview} save={editor.save} />
    <div className="v2-voice-actions">
      {editor.save !== "saving" && <PreviewButton editor={editor} />}
      <button
        type="button"
        className="v2-voice-save"
        disabled={editor.save === "saving"}
        onClick={() => void editor.saveChoice()}
      >
        {SAVE_LABELS[editor.save]}
      </button>
    </div>
    <p className="v2-voice-hint">試し聞きで確かめてから、保存で決まります。</p>
  </>
);

const Editor = ({ editor, choice }: { editor: VoiceEditor; choice: VoiceChoice }) => (
  <div className="v2-voice-body">
    {editor.saved?.isDecided === false && (
      <p className="v2-voice-undecided" role="status">
        まだ決めていません。
        <br />
        いまは、はじめの声で話します。
      </p>
    )}
    <h2 className="v2-voice-section">声の種類</h2>
    {/* 保存の間は選び直せない（保存が終わった時に、間に動かした値が消えるため）。 */}
    <VoiceTypeList
      value={choice.voiceType}
      disabled={editor.save === "saving"}
      onChange={(voiceType) => editor.setChoice({ ...choice, voiceType })}
    />
    <h2 className="v2-voice-section">話し方</h2>
    <div className="v2-voice-sliders">
      {SLIDERS.map((slider) => (
        <StepSlider
          key={slider.key}
          label={slider.label}
          steps={slider.steps}
          value={choice[slider.key]}
          disabled={editor.save === "saving"}
          onChange={(value) => editor.setChoice({ ...choice, [slider.key]: value })}
        />
      ))}
    </div>
    <div className="v2-voice-space" aria-hidden="true" />
    <Actions editor={editor} />
  </div>
);

// 下に出る知らせの分の場所。そこまで送って、知らせが保存のボタンに重ならないようにする。
const ToastRoom = () => {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    ref.current?.scrollIntoView?.({ block: "end" });
  }, []);
  return <div ref={ref} className="v2-voice-toast-room" aria-hidden="true" />;
};

// 保存せずに戻る時の確かめ。開いている間は下の画面を操作の対象から外し、手元を「編集に戻る」へ
// 移す。Escape は「編集に戻る」と同じ（消す方を目立たせない決まりに合わせる）。
const LeaveSheet = ({ onDiscard, onStay }: { onDiscard: () => void; onStay: () => void }) => {
  const sheetRef = useRef<HTMLDivElement>(null);
  const stayRef = useRef<HTMLButtonElement>(null);
  const onStayRef = useRef(onStay);
  useEffect(() => {
    onStayRef.current = onStay;
  });
  useEffect(() => {
    // 画面の外（#root の外に出るタブ帯など）も外すため、body まで上りながら各段の兄弟を外す。
    const siblings: Element[] = [];
    for (
      let node: Element | null = sheetRef.current;
      node?.parentElement;
      node = node.parentElement
    ) {
      for (const element of node.parentElement.children) {
        if (element !== node && !element.hasAttribute("inert")) siblings.push(element);
      }
      if (node.parentElement === document.body) break;
    }
    for (const element of siblings) element.setAttribute("inert", "");
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    stayRef.current?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onStayRef.current();
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
      for (const element of siblings) element.removeAttribute("inert");
      previous?.focus();
    };
  }, []);
  return (
    <div className="v2-voice-sheet-overlay" ref={sheetRef}>
      <section
        className="v2-voice-sheet"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="voice-leave-title"
        aria-describedby="voice-leave-text"
      >
        <span className="v2-voice-sheet-grabber" aria-hidden="true" />
        <h2 id="voice-leave-title">保存せずに閉じますか？</h2>
        <p id="voice-leave-text">保存していない変更が消えます。</p>
        <div className="v2-voice-sheet-actions">
          <button type="button" className="v2-voice-discard" onClick={onDiscard}>
            保存せずに閉じる
          </button>
          <button ref={stayRef} type="button" className="v2-voice-save" onClick={onStay}>
            編集に戻る
          </button>
        </div>
      </section>
    </div>
  );
};

export type VoiceScreenProps = {
  characterId: string;
  characterName: string;
  greeting?: string | null;
  onBack: () => void;
  // 端末やブラウザの戻る操作を止める口（画面の外の router が持つ）。止めるかを返す関数を渡す。
  useLeaveGuard?: (shouldBlock: () => Promise<boolean>) => void;
};

const useNoLeaveGuard = () => {};

export const VoiceScreen = ({
  characterId,
  characterName,
  greeting,
  onBack,
  useLeaveGuard = useNoLeaveGuard,
}: VoiceScreenProps) => {
  const editor = useVoiceEditor(characterId, greeting);
  const [leaving, setLeaving] = useState(false);
  // 確かめの答え（true: 保存せずに閉じる）。戻るの道が 2 つ（見出しの戻る・端末の戻る）あるので約束で待つ。
  const answer = useRef<((discard: boolean) => void) | null>(null);
  // 閉じると決めた後の移動は、端末の戻るの見張りに止めさせない。
  const allowLeave = useRef(false);
  const latest = useRef({ dirty: editor.dirty, saving: editor.save === "saving" });
  useEffect(() => {
    latest.current = { dirty: editor.dirty, saving: editor.save === "saving" };
  });
  const ask = () =>
    new Promise<boolean>((resolve) => {
      answer.current = resolve;
      setLeaving(true);
    });
  const settle = (discard: boolean) => {
    setLeaving(false);
    answer.current?.(discard);
    answer.current = null;
    if (!discard) return;
    allowLeave.current = true;
    editor.stopPreview();
  };
  // 保存中は離れない（書き込みは打ち切れないので、確かめを出しても「保存せずに」にならない）。
  useLeaveGuard(async () => {
    if (allowLeave.current) return false;
    if (latest.current.saving) return true;
    if (!latest.current.dirty) return false;
    return !(await ask());
  });
  const back = async () => {
    if (latest.current.saving) return;
    if (latest.current.dirty && !(await ask())) return;
    allowLeave.current = true;
    editor.stopPreview();
    onBack();
  };

  return (
    <div className="v2-voice-page">
      <Header name={characterName} onBack={() => void back()} />
      {editor.choice === null ? (
        <>
          {editor.load !== "error" && <h2 className="v2-voice-section">声の種類</h2>}
          <LoadingOrError editor={editor} />
        </>
      ) : (
        <Editor editor={editor} choice={editor.choice} />
      )}
      {editor.undo !== null && <ToastRoom />}
      {editor.undo !== null && (
        <div className="v2-voice-toast" role="status">
          <span>声を保存しました</span>
          <button type="button" onClick={() => void editor.undoSave()}>
            元に戻す
          </button>
        </div>
      )}
      {leaving && <LeaveSheet onDiscard={() => settle(true)} onStay={() => settle(false)} />}
    </div>
  );
};
