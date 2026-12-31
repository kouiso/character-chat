// 板 Groups「グループをつくる」。参加する子・題・場面・立場と主導を入れてつくる。
import { useRef, useState } from "react";

import { shortCharacterName } from "../lib/character-name";
import {
  createGroup,
  GROUP_MEMBERS_MAX,
  GROUP_MEMBERS_MIN,
  GROUP_ROLE_MAX,
  GROUP_SCENE_MAX,
  GROUP_TITLE_MAX,
  GroupRejectedError,
  type GroupLead,
} from "../lib/groups";

import { CharCount } from "./char-count";
import { UnsavedConfirmSheet } from "./confirm-sheet";
import { GROUP_LEAD_LABELS, GroupRoleSheet } from "./group-role-sheet";
import { AlertIcon, BackIcon, CheckIcon, ChevronIcon, ErrorCard, Face } from "./make-screen";
import { useUnsavedGuard } from "./use-unsaved-guard";

import "./clip-screen.css";
import "./group-screen.css";

import type { CharacterListItem } from "../server/characters";

// 板の 5 列 × 2 段まで見せ、残りは「もっと見る」でひらく。選んだ子は畳んでも見えるようにする
const PICKER_FOLDED = 10;

const MemberPicker = ({
  characters,
  selected,
  onToggle,
}: {
  characters: CharacterListItem[];
  selected: string[];
  onToggle: (id: string) => void;
}) => {
  const [open, setOpen] = useState(false);
  const full = selected.length >= GROUP_MEMBERS_MAX;
  const shown = open
    ? characters
    : characters.filter((c, i) => i < PICKER_FOLDED || selected.includes(c.id));
  return (
    <>
      <div role="group" aria-label="参加する子" className="v2-clip-picker">
        {shown.map((character) => {
          const checked = selected.includes(character.id);
          const shortName = shortCharacterName(character.name);
          return (
            <button
              key={character.id}
              type="button"
              role="checkbox"
              aria-checked={checked}
              aria-label={character.name}
              className="v2-clip-pick"
              disabled={!checked && full}
              onClick={() => onToggle(character.id)}
            >
              <span className="v2-clip-pick-face">
                <Face id={character.id} name={shortName} avatar={character.avatar} />
                {checked && (
                  <span className="v2-clip-pick-check" aria-hidden="true">
                    <CheckIcon size={14} />
                  </span>
                )}
              </span>
              <span className="v2-clip-pick-name">{shortName}</span>
            </button>
          );
        })}
      </div>
      {characters.length > PICKER_FOLDED && (
        <button
          type="button"
          className="v2-make-quiet-link v2-clip-more"
          aria-expanded={open}
          onClick={() => setOpen((value) => !value)}
        >
          {open ? "たたむ" : "もっと見る"}
        </button>
      )}
    </>
  );
};

// 「顔ぶれ」の札。あなたを真ん中に、両脇に先頭の 2 人の顔を置く
const Lineup = ({ members }: { members: CharacterListItem[] }) => (
  <div role="group" aria-label="顔ぶれ" className="v2-group-lineup">
    <span className="v2-group-lineup-faces">
      {members.slice(0, 2).map((member) => (
        <span key={member.id} className="v2-group-lineup-face">
          <Face id={member.id} name={shortCharacterName(member.name)} avatar={member.avatar} />
        </span>
      ))}
      <span className="v2-group-lineup-you">あなた</span>
    </span>
    <span className="v2-make-row-text">
      <span className="v2-group-lineup-count">あなたと {members.length} 人</span>
      <span className="v2-make-row-note">{members.map((member) => member.name).join("・")}</span>
    </span>
  </div>
);

const FieldError = ({ children }: { children: React.ReactNode }) => (
  <p role="alert" className="v2-group-field-error">
    <AlertIcon />
    <span>{children}</span>
  </p>
);

const MemberField = ({
  characters,
  selected,
  attempted,
  onToggle,
}: {
  characters: CharacterListItem[];
  selected: string[];
  attempted: boolean;
  onToggle: (id: string) => void;
}) => {
  const byId = new Map(characters.map((character) => [character.id, character]));
  return (
    <div className="v2-clip-field">
      <div className="v2-clip-label-row">
        <h2 className="v2-clip-label">参加する子</h2>
        {selected.length > 0 && <span className="v2-clip-label-note">{selected.length} 人</span>}
      </div>
      <MemberPicker characters={characters} selected={selected} onToggle={onToggle} />
      {selected.length === 0 ? (
        <p className="v2-clip-hint">いっしょに話す子を選んでください。</p>
      ) : (
        <Lineup members={selected.flatMap((id) => byId.get(id) ?? [])} />
      )}
      {attempted && selected.length === 1 && <FieldError>もう 1 人選んでください。</FieldError>}
      {selected.length >= GROUP_MEMBERS_MAX && (
        <p className="v2-clip-hint">
          これ以上は選べません。
          <br />
          誰かを外すと、ほかの子を選べます。
        </p>
      )}
    </div>
  );
};

const TitleField = ({
  title,
  attempted,
  onChange,
}: {
  title: string;
  attempted: boolean;
  onChange: (value: string) => void;
}) => (
  <div className="v2-clip-field">
    <label htmlFor="group-title" className="v2-clip-label">
      グループの題
    </label>
    <input
      id="group-title"
      className="v2-make-input"
      placeholder="例: 宅飲みの夜"
      value={title}
      onChange={(event) => onChange(event.target.value)}
    />
    {attempted && title.trim() === "" && <FieldError>題を入れてください。</FieldError>}
    <CharCount label="グループの題" count={title.trim().length} max={GROUP_TITLE_MAX} />
  </div>
);

const SceneField = ({ scene, onChange }: { scene: string; onChange: (value: string) => void }) => (
  <div className="v2-clip-field">
    <label htmlFor="group-scene" className="v2-clip-label">
      場面（任意）
    </label>
    <textarea
      id="group-scene"
      rows={4}
      className="v2-group-scene"
      placeholder="場所、関係、始まりの状況"
      aria-invalid={scene.length > GROUP_SCENE_MAX}
      value={scene}
      onChange={(event) => onChange(event.target.value)}
    />
    <CharCount label="場面" count={scene.length} max={GROUP_SCENE_MAX} multiline spoken />
  </div>
);

// 立場と主導はシートで選び、閉じた行には選んだ値を出す
const RoleField = ({
  userRole,
  lead,
  onUserRole,
  onLead,
}: {
  userRole: string;
  lead: GroupLead;
  onUserRole: (value: string) => void;
  onLead: (value: GroupLead) => void;
}) => {
  const [open, setOpen] = useState(false);
  // シートは閉じると消えるので、開き直しても戻せるよう下書きはここで持つ
  const [freeText, setFreeText] = useState("");
  const summary = [userRole, lead === "auto" ? "" : GROUP_LEAD_LABELS[lead]]
    .filter(Boolean)
    .join("・");
  return (
    <>
      <button
        type="button"
        className="v2-group-role"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen(true)}
      >
        <span>自分で決める</span>
        <span className="v2-group-role-note">あなたの立場・主導</span>
        <span className="v2-group-role-value">{summary || "おまかせ"}</span>
        <ChevronIcon />
      </button>
      {/* 超えたまま閉じても、送れない理由が画面に残るようにする */}
      {!open && userRole.length > GROUP_ROLE_MAX && (
        <CharCount label="あなたの立場" count={userRole.length} max={GROUP_ROLE_MAX} />
      )}
      {open && (
        <GroupRoleSheet
          userRole={userRole}
          freeText={freeText}
          lead={lead}
          onUserRole={onUserRole}
          onFreeText={setFreeText}
          onLead={onLead}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  );
};

type Draft = {
  title: string;
  scene: string;
  userRole: string;
  lead: GroupLead;
  characterIds: string[];
};

const EMPTY_DRAFT: Draft = { title: "", scene: "", userRole: "", lead: "auto", characterIds: [] };

const isDirty = (draft: Draft) =>
  draft.characterIds.length > 0 ||
  draft.title !== "" ||
  draft.scene !== "" ||
  draft.userRole !== "" ||
  draft.lead !== "auto";

const isMissing = (draft: Draft) =>
  draft.characterIds.length < GROUP_MEMBERS_MIN || draft.title.trim() === "";

const isReady = (draft: Draft) =>
  !isMissing(draft) &&
  draft.title.trim().length <= GROUP_TITLE_MAX &&
  draft.scene.length <= GROUP_SCENE_MAX &&
  draft.userRole.length <= GROUP_ROLE_MAX;

const toggleMember = (ids: string[], id: string) => {
  if (ids.includes(id)) return ids.filter((x) => x !== id);
  return ids.length < GROUP_MEMBERS_MAX ? [...ids, id] : ids;
};

type Failure = "retry" | { rejected: string };

const useCreateGroup = (onCreated: (id: string) => void) => {
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<Failure | null>(null);
  // 同じ描画の間の二度押しは state では防げない
  const running = useRef(false);

  const create = async (draft: Draft) => {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setFailure(null);
    try {
      const { id } = await createGroup({
        ...draft,
        title: draft.title.trim(),
        userRole: draft.userRole.trim(),
      });
      // 成功の後は戻さない。移る先の読み込み中にもう一度押すと、同じグループが 2 つできる
      onCreated(id);
    } catch (error) {
      setFailure(error instanceof GroupRejectedError ? { rejected: error.message } : "retry");
      running.current = false;
      setBusy(false);
    }
  };

  return { busy, failure, create };
};

const submitLabel = (busy: boolean, failure: Failure | null) => {
  if (busy) return "つくっています";
  return failure === "retry" ? "もう一度" : "グループをつくる";
};

const SubmitArea = ({
  ready,
  missing,
  attempted,
  busy,
  failure,
}: {
  ready: boolean;
  // 人数か題が足りない。ほかの理由で送れない時は、各欄の下の文が理由を言う
  missing: boolean;
  attempted: boolean;
  busy: boolean;
  failure: Failure | null;
}) => (
  <>
    {failure && (
      <ErrorCard
        message={failure === "retry" ? "グループをつくれませんでした。" : failure.rejected}
        note="入れた内容は残っています。"
      />
    )}
    <div className="v2-clip-submit">
      {missing && !attempted && (
        <p className="v2-clip-hint center">2 人以上を選んで題を入れると、つくれます。</p>
      )}
      <div role={busy ? "status" : undefined} className="v2-group-submit-wrap">
        <button
          type="submit"
          className="v2-make-primary v2-group-submit"
          aria-disabled={!ready || busy}
        >
          <span>{submitLabel(busy, failure)}</span>
        </button>
      </div>
    </div>
  </>
);

// 画面内の「戻る」は経路を変えないので、ブラウザの戻るやタブと合わせて 2 つの口で確かめる
const useLeaveConfirm = (dirty: boolean, onBack: () => void) => {
  const [asking, setAsking] = useState(false);
  const { blocker, skip } = useUnsavedGuard(dirty);
  const sheet = (asking || blocker.status === "blocked") && (
    <UnsavedConfirmSheet
      onKeep={() => {
        setAsking(false);
        blocker.reset?.();
      }}
      onDiscard={() => {
        if (blocker.status === "blocked") blocker.proceed();
        else onBack();
      }}
    />
  );
  return { back: () => (dirty ? setAsking(true) : onBack()), skip, sheet };
};

export const GroupCreateScreen = ({
  characters,
  onBack,
  onCreated,
}: {
  characters: CharacterListItem[];
  onBack: () => void;
  onCreated: (id: string) => void;
}) => {
  const [draft, setDraft] = useState(EMPTY_DRAFT);
  // 一度「つくる」を押すまでは、足りない所を赤くしない
  const [attempted, setAttempted] = useState(false);
  const leave = useLeaveConfirm(isDirty(draft), onBack);
  const { busy, failure, create } = useCreateGroup((id) => {
    leave.skip();
    onCreated(id);
  });
  const ready = isReady(draft);
  const patch = (value: Partial<Draft>) => setDraft((prev) => ({ ...prev, ...value }));

  return (
    <main className="v2-make">
      <header className="v2-make-head">
        <button
          type="button"
          aria-label="戻る"
          className="v2-make-icon-button"
          disabled={busy}
          onClick={leave.back}
        >
          <BackIcon />
        </button>
        <h1>グループをつくる</h1>
      </header>
      <form
        className="v2-clip-body form"
        onSubmit={(event) => {
          event.preventDefault();
          setAttempted(true);
          if (ready) void create(draft);
        }}
      >
        <MemberField
          characters={characters}
          selected={draft.characterIds}
          attempted={attempted}
          onToggle={(id) =>
            setDraft((prev) => ({ ...prev, characterIds: toggleMember(prev.characterIds, id) }))
          }
        />
        <TitleField
          title={draft.title}
          attempted={attempted}
          onChange={(title) => patch({ title })}
        />
        <SceneField scene={draft.scene} onChange={(scene) => patch({ scene })} />
        <RoleField
          userRole={draft.userRole}
          lead={draft.lead}
          onUserRole={(userRole) => patch({ userRole })}
          onLead={(lead) => patch({ lead })}
        />
        <SubmitArea
          ready={ready}
          missing={isMissing(draft)}
          attempted={attempted}
          busy={busy}
          failure={failure}
        />
      </form>
      {leave.sheet}
    </main>
  );
};
