// 公開カタログの一覧。絞り込みと並べ替えはクライアント側で重ねず、
// 操作ごとに GET /api/catalog の q・tag・sort へ渡す（#384 の契約）。
import { useEffect, useRef, useState, type RefObject } from "react";

import { Link } from "@tanstack/react-router";

import { avatarUrl } from "../lib/avatar-url";
import { characterInitial } from "../lib/character-name";
import { listCatalogItems } from "../lib/catalog";
import { CATALOG_TEXT_MAX, foldCatalogText, visibleLength } from "../lib/catalog-shared";
import { ChevronDownIcon, SearchIcon, XIcon } from "./meet-icon";
import { OptionSheet } from "./option-sheet";

import type { CatalogItem } from "../lib/catalog";

type Sort = "new" | "popular";

const SORT_LABELS: Record<Sort, string> = {
  new: "新着順",
  popular: "人気順",
};

const SORT_OPTIONS: { value: Sort; label: string }[] = [
  { value: "new", label: SORT_LABELS.new },
  { value: "popular", label: SORT_LABELS.popular },
];

// 頭文字の札は MeetList と同じ 4 色。同じ子はいつも同じ色。
const plateTone = (id: string) => {
  let hash = 0;
  for (const ch of id) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
  return (hash % 4) + 1;
};

const CatalogTile = ({ item }: { item: CatalogItem }) => (
  <Link
    to="/characters/$id"
    params={{ id: item.characterId }}
    aria-label={`${item.name}のプロフィール`}
    className="v2-meet-tile"
  >
    <span className="v2-meet-tile-img">
      {item.avatar ? (
        <img src={avatarUrl(item.characterId, item.avatar) ?? undefined} alt="" loading="lazy" />
      ) : (
        <span
          aria-hidden="true"
          className={`v2-meet-tile-plate plate-${plateTone(item.characterId)}`}
        >
          {characterInitial(item.name)}
        </span>
      )}
    </span>
    <span className="v2-meet-tile-text">
      <span className="v2-meet-tile-name">{item.name}</span>
      {item.tags[0] && <span className="v2-meet-tile-sub">{item.tags[0]}</span>}
      <span className="v2-meet-tile-sub">{item.playCount} 回再生</span>
    </span>
  </Link>
);

const uniqueTags = (items: CatalogItem[]) => {
  const seen = new Set<string>();
  const tags: string[] = [];
  for (const item of items) {
    for (const tag of item.tags) {
      const key = foldCatalogText(tag);
      if (seen.has(key)) continue;
      seen.add(key);
      tags.push(tag);
    }
  }
  return tags;
};

const CatalogSortSheet = ({
  sort,
  onPick,
  onClose,
}: {
  sort: Sort;
  onPick: (sort: Sort) => void;
  onClose: () => void;
}) => (
  <OptionSheet
    title="公開キャラの並び順"
    closeLabel="公開キャラの並び順を閉じる"
    options={SORT_OPTIONS}
    value={sort}
    onPick={onPick}
    onClose={onClose}
  />
);

const CatalogListTools = ({
  searching,
  sort,
  query,
  searchRef,
  onStartSearch,
  onStopSearch,
  onQuery,
  onOpenSort,
}: {
  searching: boolean;
  sort: Sort;
  query: string;
  searchRef: RefObject<HTMLInputElement | null>;
  onStartSearch: () => void;
  onStopSearch: () => void;
  onQuery: (query: string) => void;
  onOpenSort: () => void;
}) => (
  <div className="v2-meet-tools">
    {searching ? (
      <>
        <button
          type="button"
          aria-label={`公開キャラの並び順 いまは${SORT_LABELS[sort]}`}
          aria-haspopup="dialog"
          className="v2-meet-want"
          onClick={onOpenSort}
        >
          <span>{SORT_LABELS[sort]}</span>
          <ChevronDownIcon />
        </button>
        <input
          ref={searchRef}
          type="text"
          aria-label="言葉でさがす"
          placeholder="名前・紹介・札でさがす"
          value={query}
          onChange={(event) => onQuery(event.target.value)}
          className="v2-meet-search"
        />
        <button
          type="button"
          aria-label="さがすのをやめる"
          className="v2-meet-search-button"
          onClick={onStopSearch}
        >
          <XIcon />
        </button>
      </>
    ) : (
      <>
        <button
          type="button"
          aria-label={`公開キャラの並び順 いまは${SORT_LABELS[sort]}`}
          aria-haspopup="dialog"
          className="v2-meet-want"
          onClick={onOpenSort}
        >
          <span>{SORT_LABELS[sort]}</span>
          <ChevronDownIcon />
        </button>
        <button
          type="button"
          aria-label="言葉でさがす"
          className="v2-meet-search-button"
          onClick={onStartSearch}
        >
          <SearchIcon />
        </button>
      </>
    )}
  </div>
);

const CatalogEmpty = ({
  filtering,
  query,
  onClear,
}: {
  filtering: boolean;
  query: string;
  onClear: () => void;
}) => (
  <div className="v2-meet-state">
    <div className="v2-meet-state-title">
      {filtering
        ? query
          ? `「${query}」に合う公開キャラは、まだいません`
          : "この札に合う公開キャラは、まだいません"
        : "公開キャラは、まだいません"}
    </div>
    <div className="v2-meet-state-text">
      {filtering
        ? "絞り込みを外すか、この言葉のままつくれます。"
        : "自分の子を公開するか、新しくつくれます。"}
    </div>
    <div className="v2-meet-state-actions">
      {filtering ? (
        <>
          <button type="button" className="v2-meet-quiet-button" onClick={onClear}>
            絞り込みを外す
          </button>
          <Link
            to="/characters/new"
            search={query ? { name: query } : {}}
            className="v2-meet-quiet-button primary"
          >
            {query ? "この言葉でつくる" : "自分でつくる"}
          </Link>
        </>
      ) : (
        <>
          <Link to="/my" className="v2-meet-quiet-button">
            自分の子を公開する
          </Link>
          <Link to="/characters/new" className="v2-meet-quiet-button primary">
            自分でつくる
          </Link>
        </>
      )}
    </div>
  </div>
);

export const CatalogListView = () => {
  const [query, setQuery] = useState("");
  const [tag, setTag] = useState("");
  const [sort, setSort] = useState<Sort>("new");
  const [items, setItems] = useState<CatalogItem[]>([]);
  const [tagOptions, setTagOptions] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [reload, setReload] = useState(0);
  const [searching, setSearching] = useState(false);
  const [sortOpen, setSortOpen] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);
  const trimmed = query.trim();
  const overLimit = visibleLength(trimmed) > CATALOG_TEXT_MAX;

  useEffect(() => {
    if (overLimit) return undefined;
    const controller = new AbortController();
    const timer = window.setTimeout(
      () => {
        const load = async () => {
          setLoading(true);
          try {
            const next = await listCatalogItems({ q: trimmed, tag, sort }, controller.signal);
            if (controller.signal.aborted) return;
            setItems(next);
            setFailed(false);
            if (!trimmed && !tag) setTagOptions(uniqueTags(next));
          } catch (error: unknown) {
            if (controller.signal.aborted) return;
            if (!(error instanceof DOMException && error.name === "AbortError")) setFailed(true);
          } finally {
            if (!controller.signal.aborted) setLoading(false);
          }
        };
        void load();
      },
      trimmed ? 200 : 0,
    );
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [trimmed, tag, sort, reload, overLimit]);

  const filtering = trimmed !== "" || tag !== "";

  return (
    <div className="v2-meet-list v2-catalog-list">
      {tagOptions.length > 0 && (
        <div role="group" aria-label="札で絞る" className="v2-meet-chips">
          {tagOptions.map((candidate) => (
            <button
              key={candidate}
              type="button"
              aria-pressed={foldCatalogText(tag) === foldCatalogText(candidate)}
              className="v2-meet-chip"
              onClick={() =>
                setTag((prev) =>
                  foldCatalogText(prev) === foldCatalogText(candidate) ? "" : candidate,
                )
              }
            >
              <span>{candidate}</span>
            </button>
          ))}
        </div>
      )}
      <CatalogListTools
        searching={searching}
        sort={sort}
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
        onOpenSort={() => setSortOpen(true)}
      />
      {overLimit ? (
        <div className="v2-meet-state" role="alert">
          <div className="v2-meet-state-title">
            言葉は{CATALOG_TEXT_MAX}字以内になるよう直してください
          </div>
        </div>
      ) : loading ? (
        <div className="v2-meet-state" role="status">
          <div className="v2-meet-state-title">公開キャラを読み込んでいます</div>
        </div>
      ) : failed ? (
        <div className="v2-meet-state" role="alert">
          <div className="v2-meet-state-title">公開キャラを読み込めませんでした</div>
          <div className="v2-meet-state-actions">
            <button
              type="button"
              className="v2-meet-quiet-button primary"
              onClick={() => setReload((count) => count + 1)}
            >
              もう一度
            </button>
          </div>
        </div>
      ) : items.length > 0 ? (
        <div className="v2-meet-grid">
          {items.map((item) => (
            <CatalogTile key={item.characterId} item={item} />
          ))}
        </div>
      ) : (
        <CatalogEmpty
          filtering={filtering}
          query={trimmed}
          onClear={() => {
            setQuery("");
            setTag("");
          }}
        />
      )}
      {sortOpen && (
        <CatalogSortSheet
          sort={sort}
          onPick={(next) => {
            setSort(next);
            setSortOpen(false);
          }}
          onClose={() => setSortOpen(false)}
        />
      )}
    </div>
  );
};
