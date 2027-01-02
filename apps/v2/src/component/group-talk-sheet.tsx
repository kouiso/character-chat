// グループの会話の「＋」とシート（メニュー・返事の数・場面・雰囲気・発言の操作）。
import { EVERYONE_DELETED } from "../lib/group-face";
import { TalkIcon } from "./talk-icon";
import { Sheet } from "./make-screen";

import { GROUP_REPLY_COUNT_MAX } from "../lib/group-event";
import { GROUP_MOODS, type GroupMood } from "../lib/groups";

const onOff = (on: boolean) => (on ? "オン" : "オフ");

const Row = ({
  label,
  value,
  name,
  disabled,
  pressed,
  className = "",
  onClick,
}: {
  label: string;
  value?: string;
  // 読み上げ名が見た目の文と違う時だけ
  name?: string;
  disabled?: boolean;
  pressed?: boolean;
  className?: string;
  onClick?: () => void;
}) => (
  <button
    type="button"
    className={`v2-group-talk-row ${className}`.trim()}
    aria-label={name}
    aria-pressed={pressed}
    disabled={disabled}
    onClick={onClick}
  >
    <span>{label}</span>
    {value !== undefined && <span className="v2-group-talk-value">{value}</span>}
  </button>
);

export const GroupTray = ({
  mood,
  showInner,
  suggestOn,
  replyCount,
  scene,
  userRole,
  onMood,
  onInner,
  onSuggest,
  onCount,
  onScene,
  onRole,
}: {
  mood: GroupMood;
  showInner: boolean;
  suggestOn: boolean;
  replyCount: number;
  scene: string;
  userRole: string;
  onMood: () => void;
  onInner: () => void;
  onSuggest: () => void;
  onCount: () => void;
  onScene: () => void;
  onRole: () => void;
}) => {
  const place = scene.split("・").at(-1) ?? "";
  return (
    <section className="v2-group-talk-tray" aria-label="トークの操作">
      <p className="v2-group-talk-caption">よく使う</p>
      {/* 画像・しおりはグループの保存先がまだ無いので押せない */}
      <button type="button" className="v2-group-talk-image" disabled>
        <TalkIcon name="image" />
        <span>画像をもらう</span>
      </button>
      <div className="v2-group-talk-columns">
        <div>
          <p className="v2-group-talk-caption">この会話</p>
          <div className="v2-group-talk-card">
            <Row
              label="雰囲気"
              value={mood}
              name={`雰囲気を動かす いまは${mood}`}
              onClick={onMood}
            />
            <Row
              label="心の声"
              value={onOff(showInner)}
              name="心の声を表示"
              pressed={showInner}
              className="toggle"
              onClick={onInner}
            />
            <Row
              label="返事の候補"
              value={onOff(suggestOn)}
              pressed={suggestOn}
              className="toggle"
              onClick={onSuggest}
            />
            <Row
              label="返事の数"
              value={String(replyCount)}
              name={`返事の数を変える いまは ${replyCount}`}
              onClick={onCount}
            />
          </div>
        </div>
        <div>
          <p className="v2-group-talk-caption">場面</p>
          <div className="v2-group-talk-card">
            <Row
              label="いまの場面"
              value={place}
              name={`いまの場面を開く ${place}`.trim()}
              onClick={onScene}
            />
            <Row
              label="あなたの立場"
              value={userRole || "おまかせ"}
              name={`あなたの立場を決める いまは${userRole || "おまかせ"}`}
              onClick={onRole}
            />
            <Row label="しおり" value="戻りたい所に印" disabled />
            <Row label="もらう画像の設定" disabled />
          </div>
        </div>
      </div>
    </section>
  );
};

export const GroupMenuSheet = ({
  title,
  names,
  onDelete,
  onClose,
}: {
  title: string;
  names: string[];
  onDelete: () => void;
  onClose: () => void;
}) => (
  <Sheet title="メニュー" closeLabel="メニューを閉じる" onClose={onClose}>
    <div className="v2-group-talk-card menu">
      <div className="v2-group-talk-row">
        <span>グループの題</span>
        <span className="v2-group-talk-value">{title}</span>
      </div>
      <div className="v2-group-talk-row">
        <span>顔ぶれ</span>
        <span className="v2-group-talk-value">
          {names.length > 0 ? `あなたと ${names.length} 人　${names.join("・")}` : EVERYONE_DELETED}
        </span>
      </div>
    </div>
    <button type="button" className="v2-group-talk-delete" onClick={onDelete}>
      <TalkIcon name="trash" />
      <span>グループを削除</span>
    </button>
  </Sheet>
);

export const GroupCountSheet = ({
  count,
  onCount,
  onClose,
}: {
  count: number;
  onCount: (value: number) => void;
  onClose: () => void;
}) => (
  <Sheet title="返事の数" closeLabel="返事の数を閉じる" onClose={onClose}>
    <div className="v2-group-talk-count">
      <span>1 回に続く返事</span>
      <div role="group" aria-label="返事の数" className="v2-group-talk-stepper">
        <button
          type="button"
          aria-label="減らす"
          disabled={count <= 1}
          onClick={() => onCount(count - 1)}
        >
          −
        </button>
        <output>{count}</output>
        <button
          type="button"
          aria-label="増やす"
          disabled={count >= GROUP_REPLY_COUNT_MAX}
          onClick={() => onCount(count + 1)}
        >
          ＋
        </button>
      </div>
    </div>
    <p className="v2-group-talk-caption">あなたが 1 回話すと、この数だけ返事が続きます。</p>
  </Sheet>
);

export const GroupSceneSheet = ({ scene, onClose }: { scene: string; onClose: () => void }) => (
  <Sheet title="いまの場面" onClose={onClose}>
    <p className="v2-group-talk-scene-text">{scene || "記録なし"}</p>
  </Sheet>
);

export const GroupMoodSheet = ({
  mood,
  onPick,
  onClose,
}: {
  mood: GroupMood;
  onPick: (value: GroupMood) => void;
  onClose: () => void;
}) => (
  <Sheet title="雰囲気" onClose={onClose}>
    <div className="v2-group-talk-card">
      {GROUP_MOODS.map((value) => (
        <Row key={value} label={value} pressed={value === mood} onClick={() => onPick(value)} />
      ))}
    </div>
    <p className="v2-group-talk-caption">次の返事から、この雰囲気で進みます。</p>
  </Sheet>
);

export const GroupOwnActionSheet = ({
  onRewrite,
  onClose,
}: {
  onRewrite: () => void;
  onClose: () => void;
}) => (
  <Sheet title="自分の発言" onClose={onClose}>
    <div className="v2-group-talk-card">
      <Row label="書き直す" onClick={onRewrite} />
      <Row label="ここから戻る" disabled />
    </div>
  </Sheet>
);

export const GroupReplyActionSheet = ({
  onCopy,
  onClose,
}: {
  onCopy: () => void;
  onClose: () => void;
}) => (
  <Sheet title="この返事" onClose={onClose}>
    <div className="v2-group-talk-card">
      <Row label="コピー" onClick={onCopy} />
    </div>
  </Sheet>
);

export const RetryLine = ({ onClick }: { onClick: () => void }) => (
  <button type="button" className="v2-group-talk-retry" onClick={onClick}>
    <TalkIcon name="retry" />
    <span>再生成</span>
  </button>
);
