import { useCallback, useEffect, useRef, useState } from "react";

import { subscribeConversationMetaSaved } from "../lib/conversation-meta-client";
import { fetchHistory, searchHistory } from "../lib/history";

import type { HistoryHit, HistoryItem } from "../server/api-history";

// 打っている途中の 1 字ごとに本文を探しに行かない
const SEARCH_DELAY_MS = 250;

export type HistoryDeletion = { kind: "row"; item: HistoryItem } | { kind: "all" };

export const useHistoryList = () => {
  const [items, setItems] = useState<HistoryItem[] | null>(null);
  const [failed, setFailed] = useState(false);
  // 後から出した要求より古い答えで一覧を戻さない
  const latest = useRef(0);

  const reload = useCallback(() => {
    latest.current += 1;
    const sequence = latest.current;
    setFailed(false);
    void fetchHistory().then(
      (next) => {
        if (sequence === latest.current) setItems(next);
      },
      () => {
        if (sequence === latest.current) setFailed(true);
      },
    );
  }, []);

  useEffect(() => {
    reload();
    return subscribeConversationMetaSaved(reload);
  }, [reload]);

  // 消えた行だけは手元から先に外す。取り直しが電波で落ちても、無い会話を開かせない
  const removeDeleted = useCallback((deleted: HistoryDeletion) => {
    setItems((current) => {
      if (current === null) return current;
      if (deleted.kind === "all") return current.filter((item) => item.kind !== "chat");
      return current.filter(
        (item) => !(item.kind === deleted.item.kind && item.id === deleted.item.id),
      );
    });
  }, []);

  // 一覧が出ている時の取り直しの失敗では、出ている中身を消さない
  return { items, failed: failed && items === null, reload, removeDeleted };
};

export type HistorySearch =
  | { status: "searching" }
  | { status: "failed" }
  | { status: "done"; hits: HistoryHit[] };

export const useHistorySearch = (query: string, items: HistoryItem[] | null) => {
  const [result, setResult] = useState<{ query: string; search: HistorySearch } | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [seenQuery, setSeenQuery] = useState(query);
  // 言葉が変わったら前の失敗は捨てる。残すと、同じ言葉に打ち直した時に
  // 探し直している間も失敗の札が出たままになる
  if (seenQuery !== query) {
    setSeenQuery(query);
    if (result?.search.status === "failed") setResult(null);
  }

  useEffect(() => {
    if (!query) return;
    const controller = new AbortController();
    const finish = (search: HistorySearch) => {
      if (!controller.signal.aborted) setResult({ query, search });
    };
    const timer = window.setTimeout(() => {
      void searchHistory(query, controller.signal).then(
        (hits) => finish({ status: "done", hits }),
        () => finish({ status: "failed" }),
      );
    }, SEARCH_DELAY_MS);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
    // 消したり名前を変えたりした後は、本文の当たりも取り直す
  }, [query, attempt, items]);

  return {
    search: result?.query === query ? result.search : ({ status: "searching" } as const),
    retry: () => {
      setResult(null);
      setAttempt((value) => value + 1);
    },
  };
};
