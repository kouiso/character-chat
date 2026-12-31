// 履歴の 1 行（板 History）。会話とグループを同じ形で並べる。
import { Link } from "@tanstack/react-router";

import { FaceTile } from "./home-screen";

import type { HistoryItem } from "../server/api-history";

export const MoreIcon = () => (
  <svg viewBox="0 0 24 24" aria-hidden="true">
    <circle cx="6" cy="12" r="1.1" />
    <circle cx="12" cy="12" r="1.1" />
    <circle cx="18" cy="12" r="1.1" />
  </svg>
);

const PersonIcon = () => (
  <svg viewBox="0 0 24 24" aria-hidden="true">
    <circle cx="12" cy="8.5" r="3.5" />
    <path d="M5 20a7 7 0 0 1 14 0" />
  </svg>
);

export const EVERYONE_DELETED = "みんな削除されました";

const Faces = ({ item }: { item: HistoryItem }) => {
  if (item.faces.length > 1) {
    return (
      <span className="v2-history-faces" aria-hidden="true">
        <FaceTile character={item.faces[0]} className="v2-history-faces-back" />
        <FaceTile character={item.faces[1]} className="v2-history-faces-front" />
      </span>
    );
  }
  if (item.faces[0]) return <FaceTile character={item.faces[0]} className="v2-history-face" />;
  return (
    <span className="v2-history-face v2-history-face--gone" aria-hidden="true">
      <PersonIcon />
    </span>
  );
};

const RowLink = ({
  item,
  label,
  children,
}: {
  item: HistoryItem;
  label: string;
  children: React.ReactNode;
}) =>
  item.characterId === null ? (
    <Link to="/groups/$id" params={{ id: item.id }} className="v2-history-link" aria-label={label}>
      {children}
    </Link>
  ) : (
    <Link
      to="/chat/$id"
      params={{ id: item.characterId }}
      search={{ conversationId: item.id }}
      className="v2-history-link"
      aria-label={label}
    >
      {children}
    </Link>
  );

export const HistoryRow = ({
  item,
  when,
  onMenu,
}: {
  item: HistoryItem;
  when: string;
  onMenu: () => void;
}) => {
  const names = item.names || EVERYONE_DELETED;
  const group = item.kind === "group";
  return (
    <li className="v2-history-row">
      <RowLink
        item={item}
        label={
          item.names
            ? `${names}「${item.title}」のつづきを話す`
            : `${names}「${item.title}」を読み返す`
        }
      >
        <Faces item={item} />
        <span className="v2-history-body">
          <span className="v2-history-head">
            <span className={`v2-history-name${item.names ? "" : " v2-history-name--gone"}`}>
              {names}
            </span>
            <span className="v2-history-when">{when}</span>
          </span>
          <span className="v2-history-subject">
            <span className="v2-history-title">{item.title}</span>
            {group && <span className="v2-history-badge">グループ</span>}
          </span>
          {item.lastMessage && (
            <span className="v2-history-last">
              {item.lastMessage.startsWith("「") ? item.lastMessage : `「${item.lastMessage}」`}
            </span>
          )}
        </span>
      </RowLink>
      <button
        type="button"
        className="v2-history-more"
        aria-label={
          group
            ? `グループ「${item.title}」の操作（削除）`
            : `${names}「${item.title}」の操作（名前を変える・削除）`
        }
        onClick={onMenu}
      >
        <MoreIcon />
      </button>
    </li>
  );
};
