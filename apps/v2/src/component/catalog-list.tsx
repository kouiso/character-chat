// 公開カタログの一覧。絞り込みと並べ替えはクライアント側で重ねず、
// 操作ごとに GET /api/catalog の q・tag・sort へ渡す（#384 の契約）。
import { useEffect, useState } from "react";

import { Link } from "@tanstack/react-router";

import { avatarUrl } from "../lib/avatar-url";
import { listCatalogItems } from "../lib/catalog";

import type { CatalogItem } from "../lib/catalog";

type Sort = "new" | "popular";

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
          {item.name.slice(0, 1)}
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
      const key = tag.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      tags.push(tag);
    }
  }
  return tags;
};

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
            {query ? `「${query}」のままつくる` : "自分でつくる"}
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
  const trimmed = query.trim();

  useEffect(() => {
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
  }, [trimmed, tag, sort, reload]);

  const filtering = trimmed !== "" || tag !== "";

  return (
    <div className="v2-meet-list v2-catalog-list">
      <div className="v2-catalog-tools">
        <input
          type="text"
          aria-label="言葉でさがす"
          placeholder="名前・紹介・札でさがす"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          className="v2-meet-search v2-catalog-search"
        />
        <div role="group" aria-label="公開キャラの並び順" className="v2-catalog-sort">
          <button
            type="button"
            aria-pressed={sort === "popular"}
            onClick={() => setSort("popular")}
          >
            人気順
          </button>
          <button type="button" aria-pressed={sort === "new"} onClick={() => setSort("new")}>
            新着順
          </button>
        </div>
      </div>
      {tagOptions.length > 0 && (
        <div role="group" aria-label="札で絞る" className="v2-meet-chips">
          {tagOptions.map((candidate) => (
            <button
              key={candidate}
              type="button"
              aria-pressed={tag === candidate}
              className="v2-meet-chip"
              onClick={() => setTag((prev) => (prev === candidate ? "" : candidate))}
            >
              <span>{candidate}</span>
            </button>
          ))}
        </div>
      )}
      {loading ? (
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
    </div>
  );
};
