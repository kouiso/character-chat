// 出会う（板 Meet・MeetList・MeetEmpty）。デッキ（1人ずつ・左右に送る）と
// 一覧（札・見たい子・名前さがしの 2 列）。会える子は local・移行元名義・公式で、
// 公開キャラは別の公開カタログ一覧から読む。
import { useEffect, useMemo, useRef, useState } from "react";

import { Link, useNavigate } from "@tanstack/react-router";

import { avatarUrl } from "../lib/avatar-url";
import { characterInitial } from "../lib/character-name";
import { CatalogListView } from "./catalog-list";
import { MeetDeckFrame, type MeetToastState as Toast } from "./meet-deck-frame";
import { MeetDeckEmpty, MeetListEmpty } from "./meet-empty";
import { MeetHead, type MeetMode } from "./meet-head";
import { ArrowRightIcon, ChevronRightIcon, KeepIcon, XIcon } from "./meet-icon";
import {
  MeetChipRows,
  MeetListKind,
  MeetListTools,
  WANT_LABELS,
  type ListKind,
  type WantFilter,
} from "./meet-list-tool";
import { OptionSheet } from "./option-sheet";
import { setCharacterKept } from "../lib/meet";
import { type MeetTaste, readMeetTaste, sortByTaste, writeMeetTaste } from "../lib/meet-taste";
import { MeetTasteSheet } from "./meet-taste-sheet";

import "./make-screen.css";
import "./screen-state.css";
import "./meet-screen.css";

import type { MeetCharacter } from "../server/api-meet";

// 「左右に送れます」は初めての時だけ出る 1 行（板 Meet）
const HINT_KEY = "v2-meet-swipe-hint";

const FLY_MS = 240;
const TOAST_MS = 6000;
const FLICK_PX = 80;

// 頭文字の札は 4 色を行ごとに回す（KIT §1.1）。同じ子はいつも同じ色。
const plateTone = (id: string) => {
  let hash = 0;
  for (const ch of id) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
  return (hash % 4) + 1;
};

// セリフは板どおり「」で包む（home の quoteLine と同じ決まり）
const quoteLine = (text: string) => (text.startsWith("「") ? text : `「${text}」`);

// ---- デッキ（1 人ずつ） ----

const MeetCardHero = ({ item }: { item: MeetCharacter }) => (
  <div className="v2-meet-hero">
    {item.avatar ? (
      <img src={avatarUrl(item.id, item.avatar) ?? undefined} alt={item.name} draggable={false} />
    ) : (
      <span aria-hidden="true" className={`v2-meet-hero-plate plate-${plateTone(item.id)}`}>
        {characterInitial(item.name)}
      </span>
    )}
    <div className="v2-meet-hero-edge" aria-hidden="true" />
  </div>
);

const MeetCardText = ({ item, interactive }: { item: MeetCharacter; interactive: boolean }) => {
  const tags = item.tags.slice(1, 4);
  const role = item.tags[0] ? `${item.tags[0]}${item.official ? " ・ 公式" : ""}` : "";
  return (
    <>
      <div className="v2-meet-namerow">
        <h1>{item.name}</h1>
        {/* 状態とプロフィールは、長い名前の時にまとめて次の行へ送る */}
        <div className="v2-meet-namemeta">
          <span className="v2-meet-awake">起きてる</span>
          {item.own && <span className="v2-meet-kind">つくった子</span>}
          <Link
            to="/characters/$id"
            params={{ id: item.id }}
            aria-label={interactive ? `${item.name}のプロフィール` : undefined}
            tabIndex={interactive ? 0 : -1}
            className="v2-meet-profile-link"
          >
            <span>プロフィール</span>
            <ChevronRightIcon />
          </Link>
        </div>
      </div>
      {role && <div className="v2-meet-role">{role}</div>}
      <div className="v2-meet-spacer-16" aria-hidden="true" />
      {item.greeting && (
        <div className="v2-meet-bubble">
          <span>{quoteLine(item.greeting)}</span>
        </div>
      )}
      {tags.length > 0 && (
        <>
          <div className="v2-meet-spacer-12" aria-hidden="true" />
          <div className="v2-meet-tags">
            {tags.map((tag) => (
              <span key={tag}>
                <b>#</b> {tag}
              </span>
            ))}
          </div>
        </>
      )}
    </>
  );
};

// 「話す」は毎回あたらしい会話の鍵を付けて開く（characters/$id と同じ約束）。
// 鍵をレンダー時に作ると SSR とクライアントで値がずれるので、押した時に作る。
const MeetTalkLink = ({ item }: { item: MeetCharacter }) => {
  const navigate = useNavigate();
  return (
    <a
      href={`/chat/${item.id}`}
      aria-label={`${item.name}と話す`}
      className="v2-meet-talk"
      onClick={(event) => {
        event.preventDefault();
        void navigate({
          to: "/chat/$id",
          params: { id: item.id },
          search: { newChat: crypto.randomUUID() },
        });
      }}
    >
      <span>話す</span>
      <ArrowRightIcon />
    </a>
  );
};

const MeetCardActions = ({
  item,
  interactive,
  keepBusy,
  onKeep,
  onSkip,
}: {
  item: MeetCharacter;
  interactive: boolean;
  keepBusy: boolean;
  onKeep?: () => void;
  onSkip?: () => void;
}) => (
  <div className="v2-meet-actions" aria-hidden={!interactive || undefined}>
    <button
      type="button"
      aria-label={interactive ? `${item.name}を飛ばす` : undefined}
      className="v2-meet-skip"
      disabled={!interactive}
      tabIndex={interactive ? 0 : -1}
      onClick={onSkip}
    >
      <XIcon />
      <span>飛ばす</span>
    </button>
    <button
      type="button"
      aria-label={interactive ? `${item.name}をとっておく` : undefined}
      className="v2-meet-keep"
      disabled={!interactive || keepBusy}
      tabIndex={interactive ? 0 : -1}
      onClick={onKeep}
    >
      <KeepIcon />
      <span>とっておく</span>
    </button>
    {interactive ? (
      <MeetTalkLink item={item} />
    ) : (
      <span className="v2-meet-talk">
        <span>話す</span>
        <ArrowRightIcon />
      </span>
    )}
  </div>
);

const MeetCard = ({
  item,
  dragX,
  className,
  stamp,
  onKeep,
  onSkip,
  keepBusy,
}: {
  item: MeetCharacter;
  dragX?: number;
  className?: string;
  stamp?: "keep" | "skip";
  onKeep?: () => void;
  onSkip?: () => void;
  keepBusy?: boolean;
}) => {
  const interactive = onKeep !== undefined;
  const style: React.CSSProperties = {};
  if (dragX !== undefined && dragX !== 0) {
    style.transform = `translateX(${dragX}px) rotate(${dragX / 24}deg)`;
  }
  return (
    <div className={`v2-meet-card${className ? ` ${className}` : ""}`} style={style}>
      {/* 引いている向きの印（板 Meet の drag 状態。カードと一緒に傾く） */}
      {stamp && (
        <div aria-hidden="true" className={`v2-meet-stamp ${stamp}`}>
          {stamp === "keep" ? "とっておく" : "飛ばす"}
        </div>
      )}
      <MeetCardHero item={item} />
      <div className="v2-meet-body">
        <MeetCardText item={item} interactive={interactive} />
        <MeetCardActions
          item={item}
          interactive={interactive}
          keepBusy={keepBusy ?? false}
          onKeep={onKeep}
          onSkip={onSkip}
        />
      </div>
    </div>
  );
};

const readHintSeen = () => {
  try {
    return localStorage.getItem(HINT_KEY) === "1";
  } catch {
    return true;
  }
};

// 「とっておく」の保存処理。API が通ってから印を付ける
// （失敗したらカードは残り、帯からもう一度出せる）
const useMeetKeep = ({
  onKept,
  setToast,
  setFailedId,
}: {
  onKept: (id: string) => void;
  setToast: (toast: Toast | null) => void;
  setFailedId: (id: string | null) => void;
}) => {
  const [keepBusy, setKeepBusy] = useState(false);

  const doKeep = (id: string) => {
    if (keepBusy) return;
    setKeepBusy(true);
    void setCharacterKept(id)
      .then(() => {
        onKept(id);
        setFailedId(null);
        setToast({ kind: "kept" });
      })
      .catch(() => {
        setToast(null);
        setFailedId(id);
      })
      .finally(() => setKeepBusy(false));
  };

  return { keepBusy, doKeep };
};

// カードの引きずり。押した場所からのずれを追って、閾値を超えて離す（または
// 操作ボタン）と画面外へ飛ばしてから「送る」。リンク・ボタンの上では始めない。
const useMeetDrag = ({
  disabled,
  onFling,
}: {
  disabled: boolean;
  onFling: (action: "skip" | "keep") => void;
}) => {
  const [dragX, setDragX] = useState(0);
  const [dragging, setDragging] = useState(false);
  const [flying, setFlying] = useState(false);
  const startX = useRef(0);
  const flyTimer = useRef<number | null>(null);

  useEffect(
    () => () => {
      if (flyTimer.current !== null) window.clearTimeout(flyTimer.current);
    },
    [],
  );

  const fling = (action: "skip" | "keep") => {
    if (disabled || flying) return;
    setDragX(action === "skip" ? -440 : 440);
    setFlying(true);
    flyTimer.current = window.setTimeout(() => {
      setFlying(false);
      setDragX(0);
      onFling(action);
    }, FLY_MS);
  };

  const onPointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (disabled || flying) return;
    if ((event.target as HTMLElement).closest("a,button")) return;
    if (event.pointerType === "mouse" && event.button !== 0) return;
    startX.current = event.clientX;
    setDragging(true);
    event.currentTarget.setPointerCapture(event.pointerId);
  };

  const onPointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!dragging) return;
    setDragX(Math.max(-180, Math.min(180, event.clientX - startX.current)));
  };

  const onPointerUp = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!dragging) return;
    setDragging(false);
    const dx = event.clientX - startX.current;
    if (dx <= -FLICK_PX) fling("skip");
    else if (dx >= FLICK_PX) fling("keep");
    else setDragX(0);
  };

  // 取り消し（OS の割り込み等）は確定せず、カードを中央へ戻すだけにする
  const onPointerCancel = () => {
    setDragging(false);
    setDragX(0);
  };

  return {
    dragX,
    dragging,
    flying,
    fling,
    stageProps: { onPointerDown, onPointerMove, onPointerUp, onPointerCancel },
  };
};

// 台（カード＋知らせ）を置く見た目。状態は MeetDeck が持つ
const MeetStage = ({
  current,
  next,
  showUnder,
  dragX,
  className,
  stamp,
  hintSeen,
  keepBusy,
  stageProps,
  onSkip,
  onKeep,
}: {
  current: MeetCharacter;
  next?: MeetCharacter;
  showUnder: boolean;
  dragX: number;
  className: string;
  stamp?: "keep" | "skip";
  hintSeen: boolean;
  keepBusy: boolean;
  stageProps: {
    onPointerDown: (event: React.PointerEvent<HTMLDivElement>) => void;
    onPointerMove: (event: React.PointerEvent<HTMLDivElement>) => void;
    onPointerUp: (event: React.PointerEvent<HTMLDivElement>) => void;
    onPointerCancel: (event: React.PointerEvent<HTMLDivElement>) => void;
  };
  onSkip: () => void;
  onKeep: () => void;
}) => (
  <div className="v2-meet-stage" {...stageProps}>
    {next && showUnder && <MeetCard item={next} className="under" />}
    <MeetCard
      item={current}
      dragX={dragX}
      className={className}
      stamp={stamp}
      onSkip={onSkip}
      onKeep={onKeep}
      keepBusy={keepBusy}
    />
    {!hintSeen && (
      <div role="note" className="v2-meet-hint">
        <ArrowRightIcon />
        <span>左右に送れます</span>
        <ArrowRightIcon />
      </div>
    )}
  </div>
);

const MeetDeck = ({
  items,
  keptIds,
  skipped,
  setSkipped,
  revisit,
  onReset,
  failedId,
  setFailedId,
  onKept,
  onShowKept,
  onTaste,
  toast,
  setToast,
}: {
  items: MeetCharacter[];
  keptIds: Set<string>;
  // 飛ばした履歴は表示切替（デッキ⇔一覧）で消えないよう親が持つ
  skipped: string[];
  setSkipped: React.Dispatch<React.SetStateAction<string[]>>;
  // 「はじめから見る」でもう一度出す、とっておいた子
  revisit: Set<string>;
  onReset: () => void;
  failedId: string | null;
  setFailedId: (id: string | null) => void;
  onKept: (id: string) => void;
  onShowKept: () => void;
  onTaste: () => void;
  toast: Toast | null;
  setToast: (toast: Toast | null) => void;
}) => {
  const [settleKey, setSettleKey] = useState<string | null>(null);
  // 初回だけ出る 1 行は SSR とクライアントで見え方を揃えるため、
  // 最初は「見た」として描き、乗ってから実際の記憶を読む
  const [hintSeen, setHintSeen] = useState(true);
  useEffect(() => setHintSeen(readHintSeen()), []);
  const prevTopId = useRef<string | null>(null);
  const { keepBusy, doKeep } = useMeetKeep({ onKept, setToast, setFailedId });

  // デッキは「とっておいた子」と、セッション中に飛ばした子を抜いた残り
  const deck = useMemo(
    () =>
      items.filter(
        (item) => (!keptIds.has(item.id) || revisit.has(item.id)) && !skipped.includes(item.id),
      ),
    [items, keptIds, revisit, skipped],
  );
  const current = deck[0];
  const next = deck[1];

  const markHintSeen = () => {
    if (hintSeen) return;
    setHintSeen(true);
    try {
      localStorage.setItem(HINT_KEY, "1");
    } catch {
      // 書けなくても動作には影響しない
    }
  };

  const onFling = (action: "skip" | "keep") => {
    if (!current) return;
    markHintSeen();
    if (action === "keep") {
      doKeep(current.id);
    } else {
      setSkipped((prev) => [...prev, current.id]);
      setToast({ kind: "skipped" });
    }
  };

  const { dragX, dragging, flying, fling, stageProps } = useMeetDrag({
    disabled: !current,
    onFling,
  });

  // 次のカードが前に出る時、下に居た形（小さく薄い）から立ち上がる。
  // 初回表示では鳴らさん（読み込み直後に拡縮すると読みにくい）
  useEffect(() => {
    if (!current || current.id === prevTopId.current) return;
    const wasShown = prevTopId.current !== null;
    prevTopId.current = current.id;
    if (!wasShown) return;
    setSettleKey(current.id);
    const timer = window.setTimeout(() => setSettleKey(null), 300);
    return () => window.clearTimeout(timer);
  }, [current]);

  return (
    <MeetDeckFrame
      toast={toast}
      failedId={failedId}
      currentId={current?.id}
      onViewKept={() => {
        setToast(null);
        onShowKept();
      }}
      onUndo={() => {
        setSkipped((prev) => prev.slice(0, -1));
        setToast(null);
      }}
      onRetryKeep={doKeep}
    >
      {current ? (
        <MeetStage
          current={current}
          next={next}
          showUnder={dragging || flying}
          dragX={dragX}
          className={`${dragging ? "dragging" : ""} ${flying ? "fly" : ""} ${
            settleKey === current.id ? "settle" : ""
          }`}
          stamp={dragX >= 40 ? "keep" : dragX <= -40 ? "skip" : undefined}
          hintSeen={hintSeen}
          keepBusy={keepBusy}
          stageProps={stageProps}
          onSkip={() => fling("skip")}
          onKeep={() => fling("keep")}
        />
      ) : (
        <MeetDeckEmpty onReset={onReset} onTaste={onTaste} />
      )}
    </MeetDeckFrame>
  );
};

// ---- 一覧 ----

const matchesWant = (item: MeetCharacter, want: WantFilter, keptIds: Set<string>) => {
  switch (want) {
    case "official":
      return item.official;
    case "own":
      return item.own;
    case "talked":
      return item.lastTalkedAt !== null;
    case "kept":
      return keptIds.has(item.id);
    default:
      return true;
  }
};

const matchesChips = (item: MeetCharacter, chips: readonly string[]) =>
  chips.every((chip) => item.tags.some((tag) => tag.includes(chip)));

const MeetTile = ({ item }: { item: MeetCharacter }) => (
  <Link
    to="/characters/$id"
    params={{ id: item.id }}
    aria-label={`${item.name}のプロフィール`}
    className="v2-meet-tile"
  >
    <span className="v2-meet-tile-img">
      {item.avatar ? (
        <img src={avatarUrl(item.id, item.avatar) ?? undefined} alt="" loading="lazy" />
      ) : (
        <span aria-hidden="true" className={`v2-meet-tile-plate plate-${plateTone(item.id)}`}>
          {characterInitial(item.name)}
        </span>
      )}
      {item.own && <span className="v2-meet-badge top">つくった子</span>}
      {item.lastTalkedAt !== null && <span className="v2-meet-badge bottom">話したことがある</span>}
    </span>
    <span className="v2-meet-tile-text">
      <span className="v2-meet-tile-name">{item.name}</span>
      {item.tags[0] && <span className="v2-meet-tile-sub">{item.tags[0]}</span>}
    </span>
  </Link>
);

const MeetWantSheet = ({
  want,
  keptCount,
  onPick,
  onClose,
}: {
  want: WantFilter;
  keptCount: number;
  onPick: (want: WantFilter) => void;
  onClose: () => void;
}) => (
  <OptionSheet
    title="見たい子"
    closeLabel="見たい子を閉じる"
    options={(Object.keys(WANT_LABELS) as WantFilter[]).map((key) => ({
      value: key,
      label: WANT_LABELS[key],
      count: key === "kept" ? keptCount : undefined,
    }))}
    value={want}
    onPick={onPick}
    onClose={onClose}
  />
);

const MeetListView = ({
  items,
  keptIds,
  want,
  onWant,
  onShowDeck,
}: {
  items: MeetCharacter[];
  keptIds: Set<string>;
  want: WantFilter;
  onWant: (want: WantFilter) => void;
  onShowDeck: () => void;
}) => {
  const [chips, setChips] = useState<string[]>([]);
  const [wantOpen, setWantOpen] = useState(false);
  const [searching, setSearching] = useState(false);
  const [query, setQuery] = useState("");
  const searchRef = useRef<HTMLInputElement>(null);

  const filtered = useMemo(() => {
    const q = query.trim();
    return items.filter(
      (item) =>
        matchesWant(item, want, keptIds) &&
        matchesChips(item, chips) &&
        (q === "" || item.name.includes(q)),
    );
  }, [items, want, chips, query, keptIds]);
  const q = query.trim();
  const hiddenByFilters =
    q !== "" && filtered.length === 0 && items.some((item) => item.name.includes(q));

  return (
    <div className="v2-meet-list">
      <MeetChipRows
        selected={chips}
        onToggle={(chip) =>
          setChips((prev) =>
            prev.includes(chip) ? prev.filter((c) => c !== chip) : [...prev, chip],
          )
        }
      />
      <MeetListTools
        searching={searching}
        want={want}
        query={query}
        searchRef={searchRef}
        onStartSearch={() => {
          setSearching(true);
          requestAnimationFrame(() => searchRef.current?.focus());
        }}
        onStopSearch={() => {
          setSearching(false);
          setQuery("");
        }}
        onQuery={setQuery}
        onOpenWant={() => setWantOpen(true)}
      />
      {filtered.length > 0 ? (
        <div className="v2-meet-grid">
          {filtered.map((item) => (
            <MeetTile key={item.id} item={item} />
          ))}
        </div>
      ) : (
        <MeetListEmpty
          searching={searching && query.trim() !== ""}
          query={query.trim()}
          want={want}
          keptCount={keptIds.size}
          hiddenByFilters={hiddenByFilters}
          onClear={() => {
            setChips([]);
            onWant("all");
          }}
          onShowDeck={onShowDeck}
        />
      )}
      {wantOpen && (
        <MeetWantSheet
          want={want}
          keptCount={keptIds.size}
          onPick={(key) => {
            onWant(key);
            setWantOpen(false);
          }}
          onClose={() => setWantOpen(false)}
        />
      )}
    </div>
  );
};

export const MeetScreen = ({
  items,
  view,
  onView,
}: {
  items: MeetCharacter[];
  // 経路では URL が持つ（読み込み中・読めない時も同じ見え方で出すため）
  view?: MeetMode;
  onView?: (mode: MeetMode) => void;
}) => {
  const [localMode, setLocalMode] = useState<MeetMode>("deck");
  const mode = view ?? localMode;
  const setMode = onView ?? setLocalMode;
  const [revisit, setRevisit] = useState<Set<string>>(() => new Set());
  const [failedKeepId, setFailedKeepId] = useState<string | null>(null);
  const [toast, setToast] = useState<Toast | null>(null);
  // とっておいた子の集合。読み込み時の keptAt に、この画面で付けた分を足す
  const [keptIds, setKeptIds] = useState<Set<string>>(
    () => new Set(items.filter((item) => item.keptAt !== null).map((item) => item.id)),
  );
  const [want, setWant] = useState<WantFilter>("all");
  const [listKind, setListKind] = useState<ListKind>("meet");
  const [skippedIds, setSkippedIds] = useState<string[]>([]);
  const [taste, setTaste] = useState<MeetTaste>({ answered: true, tags: [] });
  const [tasteOpen, setTasteOpen] = useState(false);
  const [tasteError, setTasteError] = useState<string | null>(null);
  useEffect(() => {
    const stored = readMeetTaste();
    setTaste(stored);
    setTasteOpen(!stored.answered);
  }, []);
  const ordered = useMemo(
    () => [...sortByTaste(items, taste.tags, taste.chosenAt)],
    [items, taste.tags, taste.chosenAt],
  );

  // 知らせは 6 秒で消す（板は消え方を書いていないので、次の操作まで残り過ぎない程度）
  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(null), TOAST_MS);
    return () => window.clearTimeout(timer);
  }, [toast]);

  const onKept = (id: string) => {
    setKeptIds((prev) => new Set(prev).add(id));
    setRevisit((prev) => new Set([...prev].filter((other) => other !== id)));
  };

  return (
    <div className="v2-meet">
      <MeetHead mode={mode} onMode={setMode} />
      {mode === "deck" ? (
        <MeetDeck
          items={ordered}
          keptIds={keptIds}
          skipped={skippedIds}
          setSkipped={setSkippedIds}
          revisit={revisit}
          onReset={() => {
            setSkippedIds([]);
            setRevisit(new Set(keptIds));
          }}
          failedId={failedKeepId}
          setFailedId={setFailedKeepId}
          onKept={onKept}
          onShowKept={() => {
            setWant("kept");
            setListKind("meet");
            setMode("list");
          }}
          onTaste={() => setTasteOpen(true)}
          toast={toast}
          setToast={setToast}
        />
      ) : (
        <>
          <MeetListKind kind={listKind} onKind={setListKind} />
          {listKind === "catalog" ? (
            <CatalogListView />
          ) : (
            <MeetListView
              items={ordered}
              keptIds={keptIds}
              want={want}
              onWant={setWant}
              onShowDeck={() => setMode("deck")}
            />
          )}
        </>
      )}
      {tasteOpen && (
        <MeetTasteSheet
          initial={taste.tags}
          error={tasteError}
          onDecide={(tags) => {
            const chosenAt = Date.now();
            const saved = writeMeetTaste(tags, chosenAt);
            setTaste({ answered: true, tags, chosenAt });
            if (saved) {
              setTasteError(null);
              setTasteOpen(false);
            } else
              setTasteError(
                "好みを端末へ残せませんでした。今は並びに効いていますが、次に開く時はもう一度選ぶことになります。",
              );
          }}
          onCancel={() => {
            if (!taste.answered) {
              writeMeetTaste([]);
              setTaste({ answered: true, tags: [] });
            }
            setTasteError(null);
            setTasteOpen(false);
          }}
        />
      )}
    </div>
  );
};
