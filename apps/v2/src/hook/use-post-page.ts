// つぶやき・日記の一覧の読み込み。最初の 1 枚と「もっと前」を分けて失敗とやり直しを持つ。
import { useCallback, useEffect, useRef, useState } from "react";

import type { PostPage } from "../lib/post";

const readPage = async <Item>(url: string, signal?: AbortSignal): Promise<PostPage<Item>> => {
  const response = await fetch(url, { signal });
  if (!response.ok) throw new Error(`status ${response.status}`);
  const page: PostPage<Item> = await response.json();
  return page;
};

export const usePostPage = <Item>(url: string) => {
  const [page, setPage] = useState<PostPage<Item> | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [more, setMore] = useState<"idle" | "loading" | "error">("idle");
  const loadingMore = useRef(false);

  useEffect(() => {
    const abort = new AbortController();
    void readPage<Item>(url, abort.signal)
      .then((next) => {
        if (!abort.signal.aborted) setPage(next);
      })
      .catch(() => {
        if (!abort.signal.aborted) setFailed(true);
      });
    return () => abort.abort();
  }, [url, attempt]);

  const loadMore = useCallback(async () => {
    const cursor = page?.nextCursor;
    if (!cursor || loadingMore.current) return;
    loadingMore.current = true;
    setMore("loading");
    try {
      const next = await readPage<Item>(`${url}?cursor=${encodeURIComponent(cursor)}`);
      setPage((current) => ({
        items: [...(current?.items ?? []), ...next.items],
        nextCursor: next.nextCursor,
      }));
      setMore("idle");
    } catch {
      setMore("error");
    } finally {
      loadingMore.current = false;
    }
  }, [url, page?.nextCursor]);

  const retry = useCallback(() => {
    setFailed(false);
    setAttempt((count) => count + 1);
  }, []);

  return { page, failed, retry, more, loadMore };
};
