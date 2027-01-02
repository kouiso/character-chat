// 板 GroupTalk の見出し・話者の札・知らせ・入力欄。
import { Link } from "@tanstack/react-router";

import { avatarUrl } from "../lib/avatar-url";
import { MAX_MESSAGE_LENGTH } from "../lib/chat-limits";
import { shortCharacterName } from "../lib/character-name";

import type { GroupMood } from "../lib/groups";
import { TurnFailureBox, TurnMarker, type FailureAction } from "./chat-turn-failure";
import { RetryLine } from "./group-talk-sheet";
import { Face } from "./make-screen";
import { TalkIcon } from "./talk-icon";

import "./group-talk.css";

import type { TalkPhase, Variants } from "../hook/use-group-talk";
import type { GroupViewMember } from "../server/api-group";

// 候補を作る仕組みはグループに無いので、板の言い出しを固定で置く
const OPENERS = ["ただいま", "乾杯する", "おじゃまします"];
const FOLLOWERS = ["隣に座る", "話を聞く", "今日のこと話す"];

const Lineup = ({ members }: { members: GroupViewMember[] }) => (
  <div
    role="img"
    aria-label={`顔ぶれ あなたと ${members.length} 人 ${members.map((m) => m.name).join("・")}`}
    className="v2-group-talk-lineup"
  >
    {members.map((member) => (
      <Face
        key={member.characterId}
        id={member.characterId}
        name={shortCharacterName(member.name)}
        avatar={member.avatar}
      />
    ))}
    <span className="v2-group-talk-you">あなた</span>
  </div>
);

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
    {slow && <div className="v2-group-talk-caption">少し時間がかかっています</div>}
  </div>
);

const retryAction = (retry: () => void): FailureAction => ({
  label: "もう一度",
  onClick: retry,
  retry: true,
});

const StoppedNotice = ({ name }: { name: string | null }) => (
  <div role="status" className="v2-group-talk-notice">
    ここで止めました。{name && `${name}の返事は、まだです。`}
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
      return (
        <ReplyFailure
          failed={[...new Set(phase.failed)].map(nameOf)}
          arrived={[...new Set(phase.arrived)].map(nameOf)}
          onRetry={onRetry}
        />
      );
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
      <>
        <button
          type="button"
          className="v2-group-talk-icon"
          aria-label="前の返事"
          disabled={variants.index === 0}
          onClick={() => onChoose(variants.index - 1)}
        >
          <TalkIcon name="back" />
        </button>
        <span>別の返事</span>
        <span>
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
      </>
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
      <div className="v2-group-talk-title">
        {count > 0 && <span>あなたと {count} 人</span>}
        <h1>{title}</h1>
      </div>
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
  return (
    <>
      <div className={band ? "v2-group-talk-band" : "v2-group-talk-top"}>
        {band && <Band members={members} />}
        <Header title={title} count={members.length} onMenu={onMenu} />
      </div>
      {members.length > 1 && !band && <Lineup members={members} />}
    </>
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
  <>
    <div role="group" aria-label="次に話す子" className="v2-group-talk-chips">
      {members.map((member) => {
        const name = shortCharacterName(member.name);
        return (
          <button
            key={member.characterId}
            type="button"
            className="v2-group-talk-chip"
            aria-label={`${name}に、すぐ話してもらう`}
            disabled={blocked}
            onClick={() => onSpeak(member.characterId)}
          >
            {name}が話す
          </button>
        );
      })}
    </div>
    <div className="v2-group-talk-chips">
      <button
        type="button"
        className="v2-group-talk-chip"
        aria-label={`いまの場面を開く ${scene}`.trim()}
        onClick={onScene}
      >
        <TalkIcon name="pin" />
        <span>{scene || "いまの場面"}</span>
      </button>
      <button
        type="button"
        className="v2-group-talk-chip"
        aria-label={`雰囲気を動かす いまは${mood}`}
        onClick={onMood}
      >
        {mood}
      </button>
    </div>
  </>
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
  input,
  onInput,
  trayOpen,
  onTray,
  waiting,
  blocked,
  onSend,
  onStop,
}: {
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
    onSubmit={(event) => {
      event.preventDefault();
      onSend();
    }}
  >
    <button
      type="button"
      className="v2-make-icon-button"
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
      <button type="button" className="v2-turn-stop" aria-label="返事を止める" onClick={onStop}>
        止める
      </button>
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
      <Link to="/groups" className="v2-group-talk-chip">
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
