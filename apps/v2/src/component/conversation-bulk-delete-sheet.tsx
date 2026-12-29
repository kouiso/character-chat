// #309 板 DeleteConfirm「この子との会話をすべて」「履歴をすべて」「一部が残った時」。
import { useCallback, useEffect, useRef, useState } from "react";

import { deleteConversations, fetchConversations } from "../lib/delete-request";
import { showToast } from "../lib/toast";

import { DeleteConfirmSheet } from "./delete-confirm-sheet";

export type BulkDeleteScope =
  | { kind: "character"; characterId: string; characterName: string; count: number }
  // 履歴の全消し。1 対 1 の会話だけで、グループは残る
  | { kind: "all" };

const scopeText = (scope: BulkDeleteScope) =>
  scope.kind === "character"
    ? {
        url: `/api/characters/${encodeURIComponent(scope.characterId)}/conversations`,
        title: `${scope.characterName}との会話を、すべて削除しますか？`,
        body: [`会話 ${scope.count} 件と、その記憶・アルバムが消えます。`, "元に戻せません。"],
      }
    : {
        url: "/api/conversations",
        title: "履歴をすべて削除しますか？",
        body: [
          "これまでの会話と、",
          "会話ごとの記憶・アルバムがすべて消えます。",
          "元に戻せません。",
        ],
      };

const STORAGE_KEY = "v2:bulk-delete-failed";

const readStore = (): Record<string, string> => {
  try {
    const raw = sessionStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    return Object.fromEntries(
      Object.entries(parsed).filter(
        (entry): entry is [string, string] => typeof entry[1] === "string",
      ),
    );
  } catch {
    return {};
  }
};

const readFailedIds = (url: string, acrossScopes: boolean): string[] => {
  const store = readStore();
  return Object.entries(store)
    .filter(([, scopeUrl]) => acrossScopes || scopeUrl === url)
    .map(([id]) => id);
};

const writeFailedIds = (
  url: string,
  attemptedIds: string[],
  failedIds: string[],
): void => {
  try {
    const store = readStore();
    const originalUrlById = new Map(Object.entries(store));
    for (const id of attemptedIds) delete store[id];
    for (const id of failedIds) {
      store[id] = originalUrlById.get(id) ?? url;
    }
    if (Object.keys(store).length === 0) sessionStorage.removeItem(STORAGE_KEY);
    else sessionStorage.setItem(STORAGE_KEY, JSON.stringify(store));
  } catch {
    // 保存できなくても、開いているシートの中では今回の id でやり直せる。
  }
};

export const ConversationBulkDeleteSheet = ({
  scope,
  onDone,
  onClose,
}: {
  scope: BulkDeleteScope;
  onDone: () => void;
  onClose: () => void;
}) => {
  const { url, title, body } = scopeText(scope);
  // 行が先に消えた会話はサーバの一覧に出ないので、シートを閉じても id を残す
  const remaining = useRef<string[]>([]);
  const loaded = useRef(false);
  if (!loaded.current) {
    remaining.current = readFailedIds(url, scope.kind === "all");
    loaded.current = true;
  }

  return (
    <DeleteConfirmSheet
      title={title}
      body={body}
      confirmLabel="すべて削除する"
      failure={{ message: "会話を削除できませんでした。", note: "会話は残っています。" }}
      onConfirm={async () => {
        const attemptedIds = remaining.current;
        remaining.current = await deleteConversations(url, attemptedIds);
        writeFailedIds(url, attemptedIds, remaining.current);
        const count = remaining.current.length;
        if (count === 0) return;
        return {
          body: [`残っている会話 ${count} 件が消えます。`, "元に戻せません。"],
          message: `会話 ${count} 件を削除できませんでした。`,
          note: "その会話は残っています。",
        };
      }}
      onDone={onDone}
      onClose={onClose}
    />
  );
};

// プロフィールの入口。会話が無い時と数えられない時は出さない
export const ConversationBulkDeleteEntry = ({
  characterId,
  characterName,
}: {
  characterId: string;
  characterName: string;
}) => {
  const [count, setCount] = useState(0);
  const [open, setOpen] = useState(false);

  const reload = useCallback(() => {
    void fetchConversations(characterId)
      .then((list) => setCount(list.length))
      .catch(() => setCount(0));
  }, [characterId]);
  useEffect(reload, [reload]);

  return (
    <>
      {count > 0 && (
        <button type="button" className="v2-profile-delete-entry" onClick={() => setOpen(true)}>
          会話をすべて削除（{count} 件）
        </button>
      )}
      {open && (
        <ConversationBulkDeleteSheet
          scope={{ kind: "character", characterId, characterName, count }}
          onDone={() => {
            setOpen(false);
            showToast({ text: "会話を削除しました" });
            reload();
          }}
          onClose={() => {
            setOpen(false);
            // 一部だけ消えた後に閉じても件数を合わせる
            reload();
          }}
        />
      )}
    </>
  );
};
