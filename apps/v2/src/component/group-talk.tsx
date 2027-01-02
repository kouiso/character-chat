// 板 GroupTalk。グループの会話。返事は 1 人分ずつ届き、失敗しても先の返事と打った文は残る。
import { useEffect, useRef, useState } from "react";

import { Link } from "@tanstack/react-router";

import { useGroupSetting } from "../hook/use-group-setting";
import { useGroupTalk, type TalkMessage, type TalkPhase } from "../hook/use-group-talk";
import { useVoicePlayer } from "../hook/use-voice-player";
import { shortCharacterName } from "../lib/character-name";
import { showToast } from "../lib/toast";
import { voicePlayer } from "../lib/voice-player";
import { splitVoiceSegments } from "../lib/voice-segments";

import { GROUP_MOODS, type GroupMood } from "../lib/groups";
import { MemberMessage, OwnMessage } from "./group-talk-message";
import {
  Closed,
  Composer,
  DeletedNotice,
  EmptyTalk,
  PhaseNotice,
  ReplyControls,
  RewriteBar,
  SceneChips,
  Suggestions,
  Top,
} from "./group-talk-part";
import { GroupTray } from "./group-talk-sheet";
import { GroupSheets, type SheetName } from "./group-talk-sheet-switch";
import { SubHeader } from "./make-screen";
import { TalkIcon } from "./talk-icon";
import { VoiceErrorCard } from "./voice-error-card";

import "./group-talk.css";

import type { GroupView, GroupViewMember } from "../server/api-group";

const DELETED_NAME = "削除された子";

// 端末ごとの選択。サーバの描画と食い違わないよう、表示の後で読む
const useStored = (key: string, fallback: string) => {
  const [value, setValue] = useState(fallback);
  useEffect(() => {
    setValue(localStorage.getItem(key) ?? fallback);
  }, [key, fallback]);
  const save = (next: string) => {
    setValue(next);
    localStorage.setItem(key, next);
  };
  return [value, save] as const;
};

const NotFound = () => (
  <main className="v2-make">
    <SubHeader title="グループ" back="/groups" />
    <div className="v2-clip-body">
      <div role="alert" className="v2-make-error">
        <div className="v2-make-error-line">
          <span className="v2-make-error-icon">
            <TalkIcon name="alert" />
          </span>
          <span>
            このグループが
            <br />
            見つかりませんでした。
          </span>
        </div>
        <Link to="/groups" className="v2-group-talk-go">
          一覧へ
          <TalkIcon name="arrow" />
        </Link>
      </div>
    </div>
  </main>
);

const speak = (groupId: string, message: TalkMessage) => {
  if (!message.speakerId) return;
  const key = `group-${groupId}:${message.turn}:0`;
  voicePlayer.stop();
  voicePlayer.unlock();
  voicePlayer.enqueue(
    splitVoiceSegments(message.content).map((segment, index) => ({
      key: `${key}:0:${index}`,
      characterId: message.speakerId ?? "",
      ...segment,
    })),
    { source: "manual" },
  );
};

const Reply = ({
  groupId,
  message,
  name,
  member,
  showInner,
  children,
}: {
  groupId: string;
  message: TalkMessage;
  name: string;
  member?: GroupViewMember;
  showInner: boolean;
  children?: React.ReactNode;
}) => {
  const voice = useVoicePlayer();
  const present = member !== undefined;
  return (
    <>
      <MemberMessage
        name={name}
        member={member}
        content={message.content}
        showInner={showInner}
        gone={!present}
        onListen={present ? () => speak(groupId, message) : undefined}
      >
        {children}
      </MemberMessage>
      {voice.status === "failed" &&
        voice.failedReplyKey === `group-${groupId}:${message.turn}:0` && (
          <VoiceErrorCard afterStart={voice.failedAfterStart} onRetry={voicePlayer.retry} />
        )}
    </>
  );
};

const useMood = (groupId: string) => {
  const [stored, setMood] = useStored(`v2-group-mood:${groupId}`, "ふだん");
  const mood: GroupMood = GROUP_MOODS.find((value) => value === stored) ?? "ふだん";
  // 選んでいない時は指示文に何も足さない
  return { mood, setMood, requestMood: mood === "ふだん" ? undefined : mood };
};

type Rewriting = {
  turn: number;
  // 書き直す前に打ちかけていた文。送り損ねから戻した時は無い
  stash?: string;
};

// 打っている文と、書き直しの印。打ちかけた文も、戻す文も失わない
const useDraft = (talk: ReturnType<typeof useGroupTalk>, mood: string | undefined) => {
  const [input, setInput] = useState("");
  const [rewriting, setRewriting] = useState<Rewriting | null>(null);
  // 書き直しの印は入力欄から送る時だけ付ける（候補の送信で過去を消さない）
  const send = (content: string, rewindTo?: number) => {
    if (!content || talk.blocked) return false;
    void talk.run({ content, mood, rewindTo });
    return true;
  };
  const cancel = () => {
    setInput((current) => rewriting?.stash ?? current);
    setRewriting(null);
  };
  // 待つ間に打ち始めた文があれば、後ろに残す
  const restore = (back: { content: string; rewindTo?: number } | null) => {
    if (!back) return;
    setInput((current) => (current ? `${back.content} ${current}` : back.content));
    if (back.rewindTo !== undefined) setRewriting({ turn: back.rewindTo });
  };
  return {
    input,
    rewriting: rewriting !== null,
    cancel,
    pick: (content: string) => void send(content),
    change: (value: string) => {
      setInput(value);
      // 全部消したら書き直しもやめる
      if (value === "" && rewriting) {
        setInput(rewriting.stash ?? "");
        setRewriting(null);
      }
    },
    submit: () => {
      if (!send(input.trim(), rewriting?.turn)) return;
      setInput(rewriting?.stash ?? "");
      setRewriting(null);
    },
    withdraw: async () => restore(await talk.withdraw()),
    stop: async () => restore(await talk.stop()),
    rewrite: (message: TalkMessage) => {
      if (message.turn === null) return;
      setRewriting({ turn: message.turn, stash: rewriting ? rewriting.stash : input });
      setInput(message.content);
    },
  };
};

const useScrollToEnd = (messages: TalkMessage[], phase: TalkPhase) => {
  const log = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (log.current) log.current.scrollTop = log.current.scrollHeight;
  }, [messages, phase]);
  useEffect(() => () => voicePlayer.stop(), []);
  return log;
};

type Handedness = "right" | "left";

const Conversation = ({
  groupId,
  view,
  handedness,
}: {
  groupId: string;
  view: GroupView;
  handedness: Handedness;
}) => {
  const talk = useGroupTalk(groupId, view);
  const settings = useGroupSetting(groupId, view.group);
  const { setting, save } = settings;
  const { mood, setMood, requestMood } = useMood(groupId);
  const draft = useDraft(talk, requestMood);
  const [suggest, setSuggest] = useStored(`v2-group-suggest:${groupId}`, "on");
  const [sheet, setSheet] = useState<SheetName>(null);
  const [trayOpen, setTrayOpen] = useState(false);
  const [target, setTarget] = useState<TalkMessage | null>(null);
  const log = useScrollToEnd(talk.messages, talk.phase);

  const { members } = view;
  // みんな削除されたグループは読み返すだけ
  const readOnly = members.length === 0;
  const byId = new Map(members.map((m) => [m.characterId, shortCharacterName(m.name)]));
  const nameOf = (id: string) => byId.get(id) ?? DELETED_NAME;
  const memberOf = (id: string) => members.find((m) => m.characterId === id);
  const waiting = talk.phase.kind === "waiting";
  const unfinished = ["waiting", "reply_failed", "stopped"].includes(talk.phase.kind);
  const empty = talk.messages.length === 0;
  const lastDeleted = talk.messages.findLast((m) => m.speakerId && !byId.has(m.speakerId));
  const last = talk.messages.at(-1);

  const ask = (request: { speakers?: string[]; regenerate?: boolean }) => {
    if (!talk.blocked) void talk.run({ ...request, mood: requestMood });
  };
  const open = (name: SheetName, message: TalkMessage) => {
    setTarget(message);
    setSheet(name);
  };
  // トレイを残すと、シートの後ろに板に無い状態が重なる
  const openFromTray = (name: SheetName) => {
    setTrayOpen(false);
    setSheet(name);
  };
  const controls = (message: TalkMessage) =>
    message === last && byId.has(message.speakerId ?? "") && !unfinished ? (
      <ReplyControls
        variants={talk.variants?.turn === message.turn ? talk.variants : null}
        onChoose={(index) =>
          void talk
            .chooseVariant(index)
            .catch(() => showToast({ text: "返事を選べませんでした。" }))
        }
        onRegenerate={() => ask({ regenerate: true })}
        onMore={() => open("reply", message)}
      />
    ) : null;

  return (
    <main className="v2-group-talk">
      <Top title={view.group.title} members={members} onMenu={() => setSheet("menu")} />
      {members.length > 0 && (
        <SceneChips
          members={members}
          blocked={talk.blocked}
          scene={setting.scene}
          mood={mood}
          onSpeak={(id) => ask({ speakers: [id] })}
          onScene={() => setSheet("scene")}
          onMood={() => setSheet("mood")}
        />
      )}
      <div ref={log} className="v2-group-talk-log">
        {empty && members.length > 0 && <EmptyTalk members={members} />}
        {talk.messages.map((message) => (
          <div key={message.key} className="v2-group-talk-item">
            {message.speakerId ? (
              <Reply
                groupId={groupId}
                message={message}
                name={nameOf(message.speakerId)}
                member={memberOf(message.speakerId)}
                showInner={setting.showInner}
              >
                {controls(message)}
              </Reply>
            ) : (
              <OwnMessage
                content={message.content}
                onAction={
                  readOnly || message.turn === null ? undefined : () => open("own", message)
                }
              />
            )}
            {message === lastDeleted && members.length > 0 && <DeletedNotice />}
          </div>
        ))}
        <PhaseNotice
          phase={talk.phase}
          slow={talk.slow}
          nameOf={nameOf}
          memberOf={memberOf}
          onRetry={() => void talk.retry()}
          onWithdraw={() => void draft.withdraw()}
        />
      </div>
      {readOnly ? (
        <Closed />
      ) : (
        <footer className="v2-group-talk-footer" data-open={trayOpen}>
          {trayOpen && <span aria-hidden="true" className="v2-group-talk-grabber" />}
          {trayOpen && (
            <GroupTray
              mood={mood}
              showInner={setting.showInner}
              suggestOn={suggest === "on"}
              replyCount={setting.replyCount}
              scene={setting.scene}
              userRole={setting.userRole}
              onMood={() => openFromTray("mood")}
              onInner={() => void save({ showInner: !setting.showInner })}
              onSuggest={() => setSuggest(suggest === "on" ? "off" : "on")}
              onCount={() => openFromTray("count")}
              onScene={() => openFromTray("scene")}
              onRole={() => openFromTray("role")}
            />
          )}
          {!trayOpen && suggest === "on" && (
            <Suggestions
              empty={empty}
              blocked={talk.blocked}
              onAuto={() => ask({})}
              onPick={draft.pick}
            />
          )}
          {draft.rewriting && <RewriteBar onCancel={draft.cancel} />}
          <Composer
            handedness={handedness}
            input={draft.input}
            onInput={draft.change}
            trayOpen={trayOpen}
            onTray={() => setTrayOpen((value) => !value)}
            waiting={waiting}
            blocked={talk.blocked}
            onSend={draft.submit}
            onStop={() => void draft.stop()}
          />
        </footer>
      )}
      <GroupSheets
        groupId={groupId}
        view={view}
        sheet={sheet}
        setSheet={setSheet}
        settings={settings}
        mood={mood}
        onMood={setMood}
        target={target}
        onRewrite={draft.rewrite}
      />
    </main>
  );
};

export const GroupTalk = ({
  groupId,
  view,
  handedness = "right",
}: {
  groupId: string;
  view: GroupView | null;
  handedness?: Handedness;
}) =>
  view ? <Conversation groupId={groupId} view={view} handedness={handedness} /> : <NotFound />;
