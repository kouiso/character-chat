// プロフィール（板 Profile・13 状態）。route は読み込みだけを持ち、形と操作はここに置く。
import { Link, useCanGoBack, useNavigate, useRouter } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";

import { avatarUrl } from "../lib/avatar-url";
import { useChatOnline } from "../lib/chat-online";
import { forkCatalogItem } from "../lib/catalog";
import { dayLabel } from "../lib/day-label";
import { setCharacterKept, unsetCharacterKept } from "../lib/meet";
import { setCharacterPinned } from "../lib/pin";
import { showToast } from "../lib/toast";

import { ActionSheet } from "./action-sheet";
import { AppLoadingState } from "./app-route-state";
import { CharacterDeleteSheet } from "./character-delete-button";
import { ConversationBulkDeleteSheet } from "./conversation-bulk-delete-sheet";
import { FaceTile } from "./home-screen";
import {
  ArrowRightIcon,
  BackIcon,
  ScreenBand,
  ScreenBlock,
  Skel,
  useSlowFlag,
} from "./screen-state";
import { peekOpenings } from "./start-sheet";
import { READY_LIFE_PATHS } from "./unfinished-features";

import type { ProfileCharacter } from "../server/characters";
import type { ConversationListItem } from "../server/conversation-list";

import "./profile-screen.css";

declare module "@tanstack/react-router" {
  interface HistoryState {
    // プロフィールの「…」から編集を開いた印。編集の「戻る」が読む
    fromProfile?: boolean;
  }
}

const Icon = ({ size = 18, children }: { size?: number; children: React.ReactNode }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.75"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    {children}
  </svg>
);

const ChevronIcon = () => (
  <Icon>
    <path d="M9 5l7 7-7 7" />
  </Icon>
);

const PlaceIcon = () => (
  <Icon>
    <path d="M12 21s-6.5-5.6-6.5-10.5a6.5 6.5 0 0 1 13 0C18.5 15.4 12 21 12 21z" />
    <circle cx="12" cy="10.5" r="2.2" />
  </Icon>
);

const TackIcon = () => (
  <Icon>
    <path d="M9 4h6l-1 6 3 3H7l3-3-1-6z" />
    <path d="M12 13v7" />
  </Icon>
);

const CheckIcon = () => (
  <Icon>
    <path d="M5 12.5l4.5 4.5L19 7.5" />
  </Icon>
);

const PersonIcon = () => (
  <Icon size={24}>
    <circle cx="12" cy="8.5" r="3.5" />
    <path d="M5 20a7 7 0 0 1 14 0" />
  </Icon>
);

// 板の「…」の行は矢印でなく山形
const RowChevron = () => (
  <span className="v2-action-sheet-arrow">
    <ChevronIcon />
  </span>
);

const TrashIcon = () => (
  <Icon>
    <path d="M5 7h14" />
    <path d="M9 7V5h6v2" />
    <path d="M7 7l1 12a1 1 0 0 0 1 1h6a1 1 0 0 0 1-1l1-12" />
  </Icon>
);

const MoreIcon = () => (
  <Icon size={22}>
    <circle cx="6" cy="12" r="1.1" />
    <circle cx="12" cy="12" r="1.1" />
    <circle cx="18" cy="12" r="1.1" />
  </Icon>
);

const quote = (text: string) => (text.startsWith("「") ? text : `「${text}」`);

// 直接開いた時は戻り先が無いのでホームへ
const BackButton = () => {
  const router = useRouter();
  const canGoBack = useCanGoBack();
  return (
    <button
      type="button"
      className="v2-profile-back"
      aria-label="戻る"
      onClick={() => {
        if (canGoBack) router.history.back();
        else void router.navigate({ to: "/" });
      }}
    >
      <BackIcon />
    </button>
  );
};

const ProfileHero = ({
  character,
  onMenu,
}: {
  character: ProfileCharacter;
  onMenu: () => void;
}) => {
  const image = avatarUrl(character.id, character.avatar);
  return (
    <div className={image ? "v2-profile-hero" : "v2-profile-hero v2-profile-hero--plain"}>
      {image ? (
        <img src={image} alt={character.name} />
      ) : (
        <FaceTile character={character} className="v2-profile-hero-initial" />
      )}
      <div className="v2-profile-hero-edge" aria-hidden="true" />
      <div className="v2-profile-plate">
        <BackButton />
        <span>プロフィール</span>
      </div>
      <div className="v2-profile-menu-plate">
        <button
          type="button"
          aria-label={`${character.name}のメニュー`}
          aria-haspopup="dialog"
          onClick={onMenu}
        >
          <MoreIcon />
        </button>
      </div>
    </div>
  );
};

// 始まり方は後から足す。開いただけでは model を呼ばないので、まだ作っていない子と読めない時は節ごと出さん
const Openings = ({ characterId }: { characterId: string }) => {
  const [scenes, setScenes] = useState<string[]>([]);
  useEffect(() => {
    let shown = true;
    peekOpenings(characterId)
      .then((openings) => {
        if (shown) setScenes(openings.map((opening) => opening.scene));
      })
      .catch(() => {});
    return () => {
      shown = false;
    };
  }, [characterId]);
  if (scenes.length === 0) return null;
  return (
    <>
      <h2 className="v2-profile-section">始まり方</h2>
      <ul className="v2-profile-openings">
        {scenes.map((scene) => (
          <li key={scene}>
            <span>
              <PlaceIcon />
            </span>
            <span>{scene}</span>
          </li>
        ))}
      </ul>
    </>
  );
};

// 行き先の画面は後の作業で足すので、道の型に縛られん素の a にする
const LIFE_ROWS = [
  { path: "feed", label: "つぶやき", beforeTalk: true },
  { path: "diary", label: "日記", beforeTalk: false },
  { path: "call-schedule", label: "電話の約束", beforeTalk: false },
  { path: "anniversary", label: "おぼえている日", beforeTalk: false },
] as const;

const Life = ({ character, talked }: { character: ProfileCharacter; talked: boolean }) => {
  const rows = LIFE_ROWS.filter(
    (row) => READY_LIFE_PATHS.has(row.path) && (talked || row.beforeTalk),
  );
  if (rows.length === 0) return null;
  return (
    <>
      <h2 className="v2-profile-section">この子の暮らし</h2>
      <nav className="v2-profile-life" aria-label={`${character.name}の暮らし`}>
        {rows.map((row) => (
          <a key={row.path} href={`/characters/${encodeURIComponent(character.id)}/${row.path}`}>
            <span>{row.label}</span>
            <ChevronIcon />
          </a>
        ))}
      </nav>
    </>
  );
};

// 板は肩書きの最後の語と「公式」などを行で割らない
const ProfileMeta = ({ headline, official }: { headline: string; official: boolean }) => {
  const cut = headline.lastIndexOf("の") + 1;
  const tail = [headline.slice(cut), official ? "公式" : "つくった子"].filter(Boolean).join(" ・ ");
  return (
    <div className="v2-profile-meta">
      {headline.slice(0, cut)}
      <span>{tail}</span>
    </div>
  );
};

const ProfileBody = ({ character, talked }: { character: ProfileCharacter; talked: boolean }) => (
  <div className="v2-profile-sheet">
    <h1 className="v2-profile-name">{character.name}</h1>
    <ProfileMeta headline={character.headline} official={character.official} />
    {character.tags.length > 0 && (
      <div className="v2-profile-tags" aria-label="札">
        {character.tags.map((tag) => (
          <span key={tag}>
            <b>#</b> {tag}
          </span>
        ))}
      </div>
    )}
    {character.intro && (
      <>
        <h2 className="v2-profile-section">紹介</h2>
        <p className="v2-profile-intro">{character.intro}</p>
      </>
    )}
    {character.greeting && (
      <>
        <h2 className="v2-profile-section">はじまりのひとこと</h2>
        <div className="v2-profile-greeting">{quote(character.greeting)}</div>
      </>
    )}
    <Openings characterId={character.id} />
    <Life character={character} talked={talked} />
  </div>
);

const PinButton = ({
  name,
  pinned,
  onClick,
}: {
  name: string;
  pinned: boolean;
  onClick: () => void;
}) => (
  <button
    type="button"
    className="v2-profile-pin"
    aria-pressed={pinned}
    aria-label={pinned ? `${name}をいつもの子から外す` : `${name}をいつもの子にする`}
    onClick={onClick}
  >
    {pinned ? <CheckIcon /> : <TackIcon />}
    <span>{pinned ? "いつもの子" : "いつもの子にする"}</span>
  </button>
);

// 「はじめから」の行き先の id は描くたびに作るので、サーバと端末で違ってよい。食い違いの知らせだけ止める
// 下の帯。話したことがある子は「つづきから」、まだの子は「話す」が主になる
const ProfileActions = ({
  character,
  latest,
  pin,
}: {
  character: ProfileCharacter;
  latest: ConversationListItem | undefined;
  pin: React.ReactNode;
}) => {
  const { id, name } = character;
  if (!latest) {
    return (
      <div className="v2-profile-actions v2-profile-actions--first">
        <div className="v2-profile-actions-main">
          {pin}
          <Link
            to="/chat/$id"
            params={{ id }}
            className="v2-profile-cta"
            aria-label={`${name}と、すぐ話しはじめる`}
          >
            <span>話す</span>
            <ArrowRightIcon />
          </Link>
        </div>
        <Link
          to="/chat/$id"
          params={{ id }}
          search={{ newChat: crypto.randomUUID() }}
          suppressHydrationWarning
          className="v2-profile-restart v2-profile-restart--center"
          aria-label={`始まり方を選んで、${name}と話しはじめる`}
        >
          <span>始まり方を選んで話す</span>
          <ChevronIcon />
        </Link>
      </div>
    );
  }
  return (
    <div className="v2-profile-actions">
      <div className="v2-profile-latest">
        <span className="v2-profile-latest-text">
          <span>{latest.name}</span>
          <span> ・ {dayLabel(latest.updatedAt)}</span>
        </span>
        <Link
          to="/chat/$id"
          params={{ id }}
          search={{ newChat: crypto.randomUUID() }}
          suppressHydrationWarning
          className="v2-profile-restart"
          aria-label={`始まり方を選んで、${name}とはじめから話す`}
        >
          <span>はじめから話す</span>
          <ChevronIcon />
        </Link>
      </div>
      <div className="v2-profile-actions-main">
        {pin}
        <Link
          to="/chat/$id"
          params={{ id }}
          search={{ conversationId: latest.id }}
          className="v2-profile-cta"
          aria-label={`${name}と、つづきから話す`}
        >
          <span>つづきから</span>
          <ArrowRightIcon />
        </Link>
      </div>
    </div>
  );
};

const ProfileMenu = ({
  character,
  saved,
  conversationCount,
  onClose,
  onToggleKeep,
  onCopy,
  onDeleteConversations,
  onDeleteCharacter,
}: {
  character: ProfileCharacter;
  saved: boolean;
  conversationCount: number;
  onClose: () => void;
  onToggleKeep: () => void;
  onCopy: () => void;
  onDeleteConversations: () => void;
  onDeleteCharacter: () => void;
}) => {
  const conversations = conversationCount > 0 && (
    <button type="button" className="v2-profile-danger" onClick={onDeleteConversations}>
      <TrashIcon />
      <span>会話をすべて削除</span>
      <span className="v2-profile-count">{conversationCount} 件</span>
    </button>
  );
  const dangers = character.official ? (
    conversations
  ) : (
    <>
      {conversations}
      <button type="button" className="v2-profile-danger" onClick={onDeleteCharacter}>
        <TrashIcon />
        <span>この子を削除</span>
      </button>
    </>
  );
  return (
    <ActionSheet title={character.name} closeLabel="メニューを閉じる" onClose={onClose}>
      <div className="v2-profile-menu-group">
        {character.official ? (
          <>
            <button type="button" onClick={onToggleKeep}>
              <span>{saved ? "とっておくのをやめる" : "とっておく"}</span>
            </button>
            <button type="button" onClick={onCopy}>
              <span>自分用にコピー</span>
              <RowChevron />
            </button>
          </>
        ) : (
          <Link
            to="/characters/$id/edit"
            params={{ id: character.id }}
            state={{ fromProfile: true }}
          >
            <span>編集</span>
            <RowChevron />
          </Link>
        )}
      </div>
      {dangers && <div className="v2-profile-menu-group">{dangers}</div>}
    </ActionSheet>
  );
};

type Notice = { kind: "status" | "alert"; text: string; retry?: () => void };

// 同じ操作を二重に走らせない。終わるまで次の押下は捨てる
const useSingleFlight = () => {
  const running = useRef(false);
  return (task: () => Promise<void>) => {
    if (running.current) return;
    running.current = true;
    void task().finally(() => {
      running.current = false;
    });
  };
};

const useProfileActions = (
  character: ProfileCharacter,
  initial: { pinned: boolean; saved: boolean },
) => {
  const navigate = useNavigate();
  const router = useRouter();
  const [pinned, setPinned] = useState(initial.pinned);
  const [saved, setSaved] = useState(initial.saved);
  // 戻って来た画面は古い読み込みの値で出るので、読み直した値が届いたら合わせる
  const [loaded, setLoaded] = useState({ pinned: initial.pinned, saved: initial.saved });
  if (loaded.pinned !== initial.pinned || loaded.saved !== initial.saved) {
    setLoaded({ pinned: initial.pinned, saved: initial.saved });
    setPinned(initial.pinned);
    setSaved(initial.saved);
  }
  const [notice, setNotice] = useState<Notice | null>(null);
  const pinOnce = useSingleFlight();
  const keepOnce = useSingleFlight();
  const copyOnce = useSingleFlight();

  const pin = (next: boolean) =>
    pinOnce(async () => {
      setNotice(null);
      try {
        await setCharacterPinned(character.id, next);
        setPinned(next);
        void router.invalidate();
      } catch {
        setNotice({
          kind: "alert",
          text: next
            ? "この子をいつもの子にできませんでした"
            : "この子をいつもの子から外せませんでした",
          retry: () => pin(next),
        });
      }
    });

  const keep = (next: boolean) =>
    keepOnce(async () => {
      setNotice(null);
      try {
        await (next ? setCharacterKept : unsetCharacterKept)(character.id);
        setSaved(next);
        void router.invalidate();
        if (next) {
          showToast({
            text: `${character.name}をとっておきました`,
            action: { label: "元に戻す", run: () => keep(false) },
          });
        }
      } catch {
        setNotice({
          kind: "alert",
          text: next ? "この子をとっておけませんでした" : "とっておくのをやめられませんでした",
          retry: () => keep(next),
        });
      }
    });

  const copy = () =>
    copyOnce(async () => {
      setNotice({ kind: "status", text: "自分用にコピーしています" });
      try {
        const created = await forkCatalogItem(character.id);
        setNotice(null);
        // 「コピーしました」は着いた先の編集画面が出す
        await navigate({
          to: "/characters/$id/edit",
          params: { id: created.id },
          search: { copied: true },
        });
      } catch {
        setNotice({ kind: "alert", text: "この子をコピーできませんでした", retry: copy });
      }
    });

  return { pinned, saved, notice, pin, keep, copy };
};

export const ProfileScreen = ({
  character,
  conversations,
  pinned: initialPinned,
  saved: initialSaved,
}: {
  character: ProfileCharacter;
  // 新しい順。0 件なら「まだ話していない子」
  conversations: ConversationListItem[];
  pinned: boolean;
  saved: boolean;
}) => {
  const router = useRouter();
  const navigate = useNavigate();
  const { pinned, saved, notice, pin, keep, copy } = useProfileActions(character, {
    pinned: initialPinned,
    saved: initialSaved,
  });
  const [open, setOpen] = useState<"menu" | "conversations" | "character" | null>(null);
  const close = () => setOpen(null);
  // 一部だけ消えた後に閉じても件数を合わせる
  const closeAndReload = () => {
    close();
    void router.invalidate();
  };

  return (
    <main className="v2-profile-page">
      <ProfileHero character={character} onMenu={() => setOpen("menu")} />
      <ProfileBody character={character} talked={conversations.length > 0} />
      <div className="v2-profile-dock">
        {notice && <ScreenBand kind={notice.kind} text={notice.text} onRetry={notice.retry} />}
        <ProfileActions
          character={character}
          latest={conversations[0]}
          pin={<PinButton name={character.name} pinned={pinned} onClick={() => pin(!pinned)} />}
        />
      </div>
      {open === "menu" && (
        <ProfileMenu
          character={character}
          saved={saved}
          conversationCount={conversations.length}
          onClose={close}
          onToggleKeep={() => {
            close();
            keep(!saved);
          }}
          onCopy={() => {
            close();
            copy();
          }}
          onDeleteConversations={() => setOpen("conversations")}
          onDeleteCharacter={() => setOpen("character")}
        />
      )}
      {open === "conversations" && (
        <ConversationBulkDeleteSheet
          scope={{
            kind: "character",
            characterId: character.id,
            characterName: character.name,
            count: conversations.length,
          }}
          onDone={() => {
            showToast({ text: "会話を削除しました" });
            closeAndReload();
          }}
          onClose={closeAndReload}
        />
      )}
      {open === "character" && (
        <CharacterDeleteSheet
          characterId={character.id}
          name={character.name}
          conversations={conversations}
          onDone={() => void navigate({ to: "/my" })}
          onClose={close}
        />
      )}
    </main>
  );
};

const PlainHead = () => (
  <header className="v2-profile-plain-head">
    <BackButton />
    <h1>プロフィール</h1>
  </header>
);

// 圏外は「ほかの画面」と同じ形、長引いた時は下に帯を足す（板 HomeStates 6・8）
export const ProfileLoading = () => {
  const online = useChatOnline();
  const slow = useSlowFlag();
  const router = useRouter();
  if (!online) return <AppLoadingState />;
  return (
    <ProfileSkeleton
      band={
        slow && (
          <ScreenBand
            kind="status"
            text="時間がかかっています"
            onRetry={() => void router.invalidate({ forcePending: true })}
          />
        )
      }
    />
  );
};

const ProfileSkeleton = ({ band }: { band: React.ReactNode }) => (
  <main className="v2-profile-page">
    <div className="v2-profile-hero v2-profile-hero--skel">
      <div className="v2-profile-hero-edge" aria-hidden="true" />
      <div className="v2-profile-plate">
        <BackButton />
        <h1>プロフィール</h1>
      </div>
    </div>
    <div role="status" aria-label="読み込んでいます" className="v2-profile-sheet">
      {/* 行の高さは板の読み込み中の絵のまま。中身が出た時に位置が飛ばない */}
      <div className="v2-profile-skel v2-skel-anim">
        <div className="v2-profile-skel-head">
          <Skel width={136} height={28} hi />
        </div>
        <div className="v2-profile-skel-meta">
          <Skel width={168} height={12} />
        </div>
        <div className="v2-profile-skel-meta v2-profile-skel-tags">
          <Skel width={56} height={12} />
          <Skel width={72} height={12} />
        </div>
        <div className="v2-profile-skel-head v2-profile-skel-intro">
          <Skel width={40} height={12} hi />
        </div>
        {[350, 350, 232].map((width, index) => (
          <div key={index} className="v2-profile-skel-line">
            <Skel width={width} height={12} />
          </div>
        ))}
        <div className="v2-profile-skel-head v2-profile-skel-greeting">
          <Skel width={136} height={12} hi />
        </div>
        <Skel width={176} height={80} />
      </div>
    </div>
    <div className="v2-profile-dock">
      {band}
      <div className="v2-profile-actions v2-profile-actions-main v2-skel-anim" aria-hidden="true">
        <Skel width={168} height={56} pill />
        <Skel width={160} height={56} hi pill />
      </div>
    </div>
  </main>
);

// 消した子の道を開いた時（通知や古い履歴から来る）
export const ProfileGone = () => (
  <main className="v2-profile-page">
    <PlainHead />
    <ScreenBlock
      role="status"
      inner
      iconTone="sub"
      icon={<PersonIcon />}
      title="この子は、もういません"
      note="出会うで、ほかの子に会えます。"
    >
      <Link to="/catalog" className="v2-fill-btn">
        <span>出会うへ</span>
        <ArrowRightIcon />
      </Link>
    </ScreenBlock>
  </main>
);
