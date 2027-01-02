// 板 GroupTalk の見出し・話者の札・知らせ・入力欄。
import { Link } from "@tanstack/react-router";

import { avatarUrl } from "../lib/avatar-url";
import { MAX_MESSAGE_LENGTH } from "../lib/chat-limits";
import { shortCharacterName } from "../lib/character-name";

import type { GroupMood } from "../lib/groups";
import {
  TurnFailureBox,
  TurnMarker,
  TurnStopButton,
  type FailureAction,
} from "./chat-turn-failure";
import { RetryLine } from "./group-talk-sheet";
import { Face } from "./make-screen";
import { TalkIcon } from "./talk-icon";

import "./group-talk.css";

import type { TalkPhase, Variants } from "../hook/use-group-talk";
import type { GroupViewMember } from "../server/api-group";

// 候補を作る仕組みはグループに無いので、板の言い出しを固定で置く
const OPENERS = ["ただいま", "乾杯する", "おじゃまします"];
const FOLLOWERS = ["隣に座る", "話を聞く", "今日のこと話す"];

// 板の顔ぶれは「あなた」を真ん中に置き、両側へ子を分ける
const Lineup = ({ members }: { members: GroupViewMember[] }) => {
  const half = Math.ceil(members.length / 2);
  const faces = members.map((member) => (
    <Face
      key={member.characterId}
      id={member.characterId}
      name={shortCharacterName(member.name)}
      avatar={member.avatar}
    />
  ));
  return (
    <div
      role="img"
      aria-label={`顔ぶれ あなたと ${members.length} 人 ${members.map((m) => m.name).join("・")}`}
      className="v2-group-talk-lineup"
    >
      {faces.slice(0, half)}
      <span className="v2-group-talk-you">あなた</span>
      {faces.slice(half)}
    </div>
  );
};

const Band = ({ members }: { members: GroupViewMember[] }) => (
  <div className="v2-group-talk-band-pictures">
    {members.map((member) => (
      <div key={member.characterId}>
        <img
          src={avatarUrl(member.characterId, member.avatar) ?? undefined}
          alt={member.name}
          onError={(e) => e.currentTarget.remove()}
        />
      </div>
    ))}
  </div>
);

const Waiting = ({
  name,
  member,
  slow,
}: {
  name: string;
  member?: GroupViewMember;
  slow: boolean;
}) => (
  <div className="v2-group-talk-reply">
    <div className="v2-group-talk-name">
      {member && <Face id={member.characterId} name={name} avatar={member.avatar} />}
      {name}
    </div>
    <div className="v2-group-talk-writing">
      <div
        role="status"
        aria-label={
          slow ? `少し時間がかかっています。${name}が書いています` : `${name}が書いています`
        }
        className="v2-group-talk-dots"
      >
        <span />
        <span />
        <span />
      </div>
      {slow && <span className="v2-group-talk-caption">少し時間がかかっています</span>}
    </div>
  </div>
);

const retryAction = (retry: () => void): FailureAction => ({
  label: "もう一度",
  onClick: retry,
  retry: true,
});

const StoppedNotice = ({ name }: { name: string | null }) => (
  <div role="status" className="v2-group-talk-stopped">
    <TalkIcon name="stop" />
    <span>ここで止めました。{name && `${name}の返事は、まだです。`}</span>
  </div>
);

const ReplyFailure = ({
  failed,
  arrived,
  onRetry,
}: {
  failed: string[];
  arrived: string[];
  onRetry: () => void;
}) => {
  const partly = arrived.length > 0;
  return (
    <TurnFailureBox
      primary={
        partly ? `${failed.join("と")}の返事が届きませんでした。` : "返事が届きませんでした。"
      }
      secondary={partly ? `${arrived.join("と")}の返事は残っています。` : undefined}
      actions={[retryAction(onRetry)]}
    />
  );
};

const SEND_FAILURES = {
  send_failed: { primary: "メッセージを送れませんでした。", secondary: undefined },
  offline: { primary: "オフラインです。", secondary: "つながったら、もう一度送れます。" },
  rejected: { primary: "このままでは送れません。", secondary: undefined },
};

const SendFailure = ({
  phase,
  onRetry,
  onWithdraw,
}: {
  phase: { kind: keyof typeof SEND_FAILURES; note?: string };
  onRetry: () => void;
  onWithdraw: () => void;
}) => {
  const { primary, secondary } = SEND_FAILURES[phase.kind];
  const withdraw = { label: "入力に戻す", onClick: onWithdraw };
  return (
    <>
      <TurnMarker text="まだ送れていません" icon />
      <TurnFailureBox
        primary={primary}
        secondary={phase.note ?? secondary}
        // 断られた文は同じまま送り直しても通らない
        actions={phase.kind === "rejected" ? [withdraw] : [retryAction(onRetry), withdraw]}
      />
    </>
  );
};

const PartialFailure = ({
  phase,
  nameOf,
  memberOf,
  onRetry,
}: {
  phase: Extract<TalkPhase, { kind: "reply_failed" }>;
  nameOf: (id: string) => string;
  memberOf: (id: string) => GroupViewMember | undefined;
  onRetry: () => void;
}) => {
  const failed = [...new Set(phase.failed)];
  // 1 人だけ届かなかった時は、板どおりその子の名前の下に知らせる
  const only = failed.length === 1 && phase.arrived.length > 0 ? failed[0] : undefined;
  const member = only ? memberOf(only) : undefined;
  return (
    <div className="v2-group-talk-reply">
      {member && (
        <div className="v2-group-talk-name">
          <Face id={member.characterId} name={nameOf(member.characterId)} avatar={member.avatar} />
          {nameOf(member.characterId)}
        </div>
      )}
      <ReplyFailure
        failed={failed.map(nameOf)}
        arrived={[...new Set(phase.arrived)].map(nameOf)}
        onRetry={onRetry}
      />
    </div>
  );
};

export const PhaseNotice = ({
  phase,
  slow,
  nameOf,
  memberOf,
  onRetry,
  onWithdraw,
}: {
  phase: TalkPhase;
  slow: boolean;
  nameOf: (id: string) => string;
  memberOf: (id: string) => GroupViewMember | undefined;
  onRetry: () => void;
  onWithdraw: () => void;
}) => {
  switch (phase.kind) {
    case "idle":
      return null;
    case "waiting":
      return phase.speakerId ? (
        <Waiting name={nameOf(phase.speakerId)} member={memberOf(phase.speakerId)} slow={slow} />
      ) : null;
    case "stopped":
      return <StoppedNotice name={phase.speakerId ? nameOf(phase.speakerId) : null} />;
    case "reply_failed":
      return <PartialFailure phase={phase} nameOf={nameOf} memberOf={memberOf} onRetry={onRetry} />;
    default:
      return <SendFailure phase={phase} onRetry={onRetry} onWithdraw={onWithdraw} />;
  }
};

export const ReplyControls = ({
  variants,
  onChoose,
  onRegenerate,
  onMore,
}: {
  variants: Variants | null;
  onChoose: (index: number) => void;
  onRegenerate: () => void;
  onMore: () => void;
}) => (
  <div className="v2-group-talk-controls">
    {variants && (
      <div className="v2-group-talk-variants">
        <button
          type="button"
          className="v2-group-talk-icon"
          aria-label="前の返事"
          disabled={variants.index === 0}
          onClick={() => onChoose(variants.index - 1)}
        >
          <TalkIcon name="back" />
        </button>
        <span className="v2-group-talk-variant-label">別の返事</span>
        <span className="v2-group-talk-variant-count">
          {variants.index + 1}/{variants.list.length}
        </span>
        <button
          type="button"
          className="v2-group-talk-icon"
          aria-label="次の返事"
          disabled={variants.index === variants.list.length - 1}
          onClick={() => onChoose(variants.index + 1)}
        >
          <TalkIcon name="next" />
        </button>
      </div>
    )}
    <RetryLine onClick={onRegenerate} />
    <button
      type="button"
      className="v2-group-talk-icon"
      aria-label="もっと（この返事の操作）"
      onClick={onMore}
    >
      <TalkIcon name="more" />
    </button>
  </div>
);

const Header = ({ title, count, onMenu }: { title: string; count: number; onMenu: () => void }) => (
  <header className="v2-make-head">
    <div className="v2-group-talk-nameplate">
      <Link to="/groups" aria-label="戻る" className="v2-make-icon-button">
        <TalkIcon name="back" />
      </Link>
      {count > 0 ? (
        <>
          <h1>あなたと {count} 人</h1>
          <span className="v2-group-talk-title">{title}</span>
        </>
      ) : (
        <h1>{title}</h1>
      )}
    </div>
    <button type="button" className="v2-make-icon-button" aria-label="メニュー" onClick={onMenu}>
      <TalkIcon name="menu" />
    </button>
  </header>
);

// 絵を並べる帯は 2 人とも絵がある時だけ。3 人からと、絵の無い子が居る時は顔ぶれにする
export const Top = ({
  title,
  members,
  onMenu,
}: {
  title: string;
  members: GroupViewMember[];
  onMenu: () => void;
}) => {
  const band = members.length === 2 && members.every((m) => m.avatar);
  const lineup = !band && members.length > 1;
  const kind = band ? "band" : lineup ? "crowd" : "plain";
  return (
    <div className={`v2-group-talk-top ${kind}`}>
      {band && <Band members={members} />}
      {lineup && <Lineup members={members} />}
      <Header title={title} count={members.length} onMenu={onMenu} />
    </div>
  );
};

export const SceneChips = ({
  members,
  blocked,
  scene,
  mood,
  onSpeak,
  onScene,
  onMood,
}: {
  members: GroupViewMember[];
  blocked: boolean;
  scene: string;
  mood: GroupMood;
  onSpeak: (characterId: string) => void;
  onScene: () => void;
  onMood: () => void;
}) => (
  <div className="v2-group-talk-stage">
    <div
      role="group"
      aria-label="次に話す子"
      className={`v2-group-talk-speakers ${members.length === 2 ? "pair" : ""}`}
    >
      {members.map((member) => {
        const name = shortCharacterName(member.name);
        return (
          <button
            key={member.characterId}
            type="button"
            className="v2-group-talk-speaker"
            aria-label={`${name}に、すぐ話してもらう`}
            disabled={blocked}
            onClick={() => onSpeak(member.characterId)}
          >
            {name}が話す
          </button>
        );
      })}
    </div>
    <div className="v2-group-talk-scene">
      <button
        type="button"
        className="v2-group-talk-place"
        aria-label={`いまの場面を開く ${scene}`.trim()}
        onClick={onScene}
      >
        <TalkIcon name="pin" />
        <span>{scene || "いまの場面"}</span>
      </button>
      <span aria-hidden="true" className="v2-group-talk-divider" />
      <button
        type="button"
        className="v2-group-talk-mood"
        aria-label={`雰囲気を動かす いまは${mood}`}
        onClick={onMood}
      >
        <span aria-hidden="true" className="v2-group-talk-mood-dot" />
        <span>{mood}</span>
        <TalkIcon name="down" />
      </button>
    </div>
  </div>
);

export const Suggestions = ({
  empty,
  blocked,
  onAuto,
  onPick,
}: {
  empty: boolean;
  blocked: boolean;
  onAuto: () => void;
  onPick: (text: string) => void;
}) => (
  <div role="group" aria-label="返事の候補" className="v2-group-talk-chips">
    <button
      type="button"
      className="v2-group-talk-chip"
      aria-label="成り行きにまかせる（次に話す子はおまかせ）"
      disabled={blocked}
      onClick={onAuto}
    >
      成り行きで
    </button>
    {(empty ? OPENERS : FOLLOWERS).map((text) => (
      <button
        key={text}
        type="button"
        className="v2-group-talk-chip"
        disabled={blocked}
        onClick={() => onPick(text)}
      >
        {text}
      </button>
    ))}
  </div>
);

export const Composer = ({
  handedness,
  input,
  onInput,
  trayOpen,
  onTray,
  waiting,
  blocked,
  onSend,
  onStop,
}: {
  handedness: "right" | "left";
  input: string;
  onInput: (value: string) => void;
  trayOpen: boolean;
  onTray: () => void;
  waiting: boolean;
  blocked: boolean;
  onSend: () => void;
  onStop: () => void;
}) => (
  <form
    className="v2-group-talk-composer"
    data-hand={handedness}
    onSubmit={(event) => {
      event.preventDefault();
      onSend();
    }}
  >
    <button
      type="button"
      className="v2-make-icon-button v2-group-talk-plus"
      aria-label={trayOpen ? "閉じる" : "ひらく（画像・しおり・場面）"}
      aria-expanded={trayOpen}
      onClick={onTray}
    >
      <TalkIcon name={trayOpen ? "close" : "plus"} />
    </button>
    <input
      aria-label="メッセージ"
      placeholder="なに話す？"
      maxLength={MAX_MESSAGE_LENGTH}
      value={input}
      onChange={(event) => onInput(event.target.value)}
    />
    {waiting ? (
      <TurnStopButton disabled={false} onClick={onStop} />
    ) : (
      <button
        type="submit"
        className="v2-make-icon-button"
        aria-label="送信"
        disabled={blocked || !input.trim()}
      >
        <TalkIcon name="send" />
      </button>
    )}
  </form>
);

export const EmptyTalk = ({ members }: { members: GroupViewMember[] }) => (
  <div className="v2-group-talk-empty">
    <p>まだ、だれも話していません</p>
    <p>
      なにか送ると、
      {members.length > 2 ? "みんな" : members.map((m) => shortCharacterName(m.name)).join("と")}が
      <br />
      順番に返事をします。
    </p>
  </div>
);

export const Closed = () => (
  <div className="v2-group-talk-closed-area">
    <div role="status" className="v2-group-talk-closed">
      <p>
        <span>みんな削除されたグループです。</span>
        <span className="v2-group-talk-closed-note">これまでの会話は、このまま読めます。</span>
      </p>
      <Link to="/groups" className="v2-group-talk-go">
        一覧へ
        <TalkIcon name="arrow" />
      </Link>
    </div>
  </div>
);

export const DeletedNotice = () => (
  <div role="status" className="v2-group-talk-notice">
    この子は削除されました。ここから先は話しません。
    <br />
    これまでの発言は、このまま残ります。
  </div>
);

export const RewriteBar = ({ onCancel }: { onCancel: () => void }) => (
  <div className="v2-group-talk-rewrite">
    <span>書き直し中です。送ると、この発言から後ろを差し替えます。</span>
    <button type="button" className="v2-group-talk-chip" onClick={onCancel}>
      取り消す
    </button>
  </div>
);
