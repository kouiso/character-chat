// 板 Groups「一覧」。顔ぶれ・題・直近の発言を 1 行にまとめ、新しい順に並べる。
import { useState } from "react";

import { Link } from "@tanstack/react-router";

import { shortCharacterName } from "../lib/character-name";
import { dayLabel } from "../lib/day-label";

import { GroupDeleteSheet } from "./group-delete-sheet";
import { BottomBar, EmptyState, Face, PlusIcon, SubHeader } from "./make-screen";

import "./group-screen.css";

import type { GroupContinuationRow } from "@v2/db";
import type { CharacterListItem } from "../server/characters";

// 顔は 3 人分まで重ねる。全員削除された場は人の図像 1 つ
const Faces = ({ members }: { members: CharacterListItem[] }) => (
  <span
    className={members.length > 2 ? "v2-group-faces many" : "v2-group-faces"}
    aria-hidden="true"
  >
    {members.slice(0, 3).map((member) => (
      <span key={member.id}>
        <Face id={member.id} name={shortCharacterName(member.name)} avatar={member.avatar} />
      </span>
    ))}
    {members.length === 0 && (
      <span>
        <span className="v2-clip-noface">
          <svg viewBox="0 0 24 24">
            <circle cx="12" cy="8.5" r="3.5" />
            <path d="M5 20a7 7 0 0 1 14 0" />
          </svg>
        </span>
      </span>
    )}
  </span>
);

const quote = (text: string) => (text.startsWith("「") ? text : `「${text}」`);

export const GroupListScreen = ({
  groups,
  characters,
  onCreate,
  onDeleted,
}: {
  groups: GroupContinuationRow[];
  characters: CharacterListItem[];
  onCreate: () => void;
  onDeleted: () => void;
}) => {
  const [deleting, setDeleting] = useState<{ id: string; title: string } | null>(null);
  const byId = new Map(characters.map((character) => [character.id, character]));

  if (groups.length === 0) {
    return (
      <main className="v2-make">
        <SubHeader title="グループ" back="/create" />
        <div className="v2-make-body">
          <EmptyState
            title="まだ、グループはありません"
            text={
              <>
                2 人以上の子を呼んで、
                <br />
                いっしょに話せます。
              </>
            }
          >
            <div className="v2-make-gap-8" aria-hidden="true" />
            <button type="button" className="v2-make-primary v2-make-wide" onClick={onCreate}>
              <PlusIcon />
              <span>グループをつくる</span>
            </button>
          </EmptyState>
        </div>
      </main>
    );
  }

  return (
    <main className="v2-make has-bottom-bar">
      <SubHeader title="グループ" back="/create" />
      <div className="v2-make-body">
        <ul className="v2-make-list">
          {groups.map((group) => {
            const members = group.memberIds.flatMap((id) => byId.get(id) ?? []);
            const count = members.length > 0 ? `あなたと ${members.length} 人` : "";
            const names = members.map((m) => shortCharacterName(m.name)).join("・");
            return (
              <li key={group.id} className="v2-make-row">
                <Link
                  to="/groups/$id"
                  params={{ id: group.id }}
                  aria-label={`${group.title}を開く ${count ? `${count} ${names}` : "みんな削除されました"}`}
                  className="v2-make-row-link v2-group-row"
                >
                  <Faces members={members} />
                  <span className="v2-make-row-text">
                    <span className="v2-group-row-head">
                      <span className="v2-make-row-name">{group.title}</span>
                      <span className="v2-make-row-date">{dayLabel(group.updatedAt)}</span>
                    </span>
                    <span className="v2-make-row-note">
                      {count ? (
                        <>
                          <span className="v2-group-count">{count}</span>　{names}
                        </>
                      ) : (
                        "みんな削除されました"
                      )}
                    </span>
                    {group.lastMessage && (
                      <span className="v2-make-row-note">{quote(group.lastMessage)}</span>
                    )}
                  </span>
                </Link>
                <button
                  type="button"
                  aria-label={`「${group.title}」を削除`}
                  className="v2-make-row-action v2-make-row-button"
                  onClick={() => setDeleting(group)}
                >
                  削除
                </button>
              </li>
            );
          })}
        </ul>
      </div>
      {deleting && (
        <GroupDeleteSheet
          groupId={deleting.id}
          title={deleting.title}
          onDone={() => {
            setDeleting(null);
            onDeleted();
          }}
          onClose={() => setDeleting(null)}
        />
      )}
      <BottomBar>
        <button type="button" className="v2-make-primary" onClick={onCreate}>
          <PlusIcon />
          <span>グループをつくる</span>
        </button>
      </BottomBar>
    </main>
  );
};
