// #309 板 DeleteConfirm「この子との会話をすべて」「履歴をすべて」「一部が残った時」。
import { useRef } from "react";

import { forgetActiveConversation } from "../lib/chat-session";
import { deleteConversations } from "../lib/delete-request";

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

const writeFailedIds = (url: string, attemptedIds: string[], failedIds: string[]): void => {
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
        try {
          remaining.current = await deleteConversations(url, attemptedIds);
        } finally {
          // 区切りの途中で失敗しても、前の区切りの会話はもう消えている
          forgetActiveConversation(scope.kind === "character" ? scope.characterId : undefined);
        }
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
