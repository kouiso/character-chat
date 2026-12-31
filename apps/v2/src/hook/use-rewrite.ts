// 発言の書き直しと、流れを分けた後の行き来。返事の枝と発言の枝を結ぶ欄が DB に無いので、
// どの返事がどちらの流れかは画面を開いている間だけ覚える。
import { useRef, useState, type RefObject } from "react";
import { z } from "zod";

import { listBranchSiblings, runBranchAction, type BranchSibling } from "../lib/branch";
import { MAX_MESSAGE_LENGTH } from "../lib/chat-limits";
import type { ChatBubble } from "../lib/chat-session";

import type { TalkFailureKind } from "../component/talk-action-failure";

type Edit = {
  turn: number;
  draft: string;
  stage: "editing" | "confirm" | "posting";
  fork: boolean;
  empty: boolean;
};

type Side = { userId: string; replyId: string | null };
type Flow = {
  turn: number;
  on: "original" | "forked";
  original: Side;
  forked: Side;
  originalReplyIds: string[];
};

const rewriteResponseSchema = z.object({ messageId: z.string() });

const sendable = (content: string) => content.length > 0 && content.length <= MAX_MESSAGE_LENGTH;

// 書き直しを送る。流れを分ける時は、戻れるように元の発言と返事を覚えて返す。
const postRewrite = async (input: {
  characterId: string;
  conversationId: string;
  turn: number;
  content: string;
  fork: boolean;
  userId: string | null;
  replyId: string | null;
}): Promise<Flow | null> => {
  const { characterId, conversationId, turn, content, userId, replyId } = input;
  const fork = input.fork && userId !== null;
  const siblings = fork
    ? await listBranchSiblings(characterId, conversationId, turn, "assistant")
    : [];
  const response = await runBranchAction(characterId, conversationId, {
    action: "rewrite",
    turn,
    content,
  });
  if (!fork) return null;
  const { messageId } = rewriteResponseSchema.parse(await response.json());
  return {
    turn,
    on: "forked",
    original: { userId, replyId },
    forked: { userId: messageId, replyId: null },
    originalReplyIds: [...siblings.map((item) => item.id), ...(replyId ? [replyId] : [])],
  };
};

export const useRewrite = ({
  characterId,
  conversationId,
  bubbles,
  reload,
  regenerate,
  report,
  clear,
}: {
  characterId: string;
  conversationId: RefObject<string | null>;
  bubbles: RefObject<ChatBubble[]>;
  reload: () => Promise<void>;
  regenerate: (turn: number) => Promise<void>;
  report: (kind: TalkFailureKind, retry: () => void) => void;
  clear: (kind: TalkFailureKind) => void;
}) => {
  const [edit, setEditState] = useState<Edit | null>(null);
  // 失敗の「もう一度」は、失敗した後に直した文で送る。
  const editRef = useRef<Edit | null>(null);
  const setEdit = (next: Edit | null) => {
    editRef.current = next;
    setEditState(next);
  };
  const patch = (next: Partial<Edit>) => {
    if (editRef.current) setEdit({ ...editRef.current, ...next });
  };
  const [flow, setFlow] = useState<Flow | null>(null);

  const rowId = (turn: number, role: "user" | "assistant") =>
    bubbles.current.find((bubble) => bubble.turn === turn && bubble.role === role)?.id ?? null;

  // 前の書き直しの失敗の札を残すと、その「もう一度」が今開いている発言を送ってしまう。
  const clearFailures = () => {
    clear("fork");
    clear("rewrite");
  };

  const start = (turn: number, text: string) => {
    clearFailures();
    setEdit({ turn, draft: text, stage: "editing", fork: false, empty: false });
  };

  const cancel = () => {
    clearFailures();
    setEdit(null);
  };

  const submit = () => {
    const current = editRef.current;
    if (!current || current.draft.length > MAX_MESSAGE_LENGTH) return;
    if (!current.draft.trim()) patch({ empty: true });
    else patch({ stage: "confirm" });
  };

  const commit = async (fork: boolean) => {
    const current = editRef.current;
    const target = conversationId.current;
    if (!current || !target || current.stage === "posting") return;
    const { turn } = current;
    const content = current.draft.trim();
    if (!sendable(content)) return;
    const kind = fork ? "fork" : "rewrite";
    clearFailures();
    patch({ stage: "posting", fork });
    let next: Flow | null;
    try {
      next = await postRewrite({
        characterId,
        conversationId: target,
        turn,
        content,
        fork,
        userId: rowId(turn, "user"),
        replyId: rowId(turn, "assistant"),
      });
    } catch {
      patch({ stage: "editing" });
      report(kind, () => {
        if (editRef.current?.turn === turn) void commit(fork);
      });
      return;
    }
    setEdit(null);
    setFlow(next);
    await reload();
    await regenerate(turn);
  };

  const switchFlow = async () => {
    const target = conversationId.current;
    if (!flow || !target) return;
    const to = flow.on === "forked" ? "original" : "forked";
    const userId = rowId(flow.turn, "user");
    const replyId = rowId(flow.turn, "assistant");
    clear("activate");
    try {
      await runBranchAction(characterId, target, {
        action: "activate",
        messageId: flow[to].userId,
      });
      const reply = flow[to].replyId;
      if (reply) {
        await runBranchAction(characterId, target, { action: "activate", messageId: reply });
      }
    } catch {
      report("activate", () => void switchFlow());
      return;
    }
    setFlow({
      ...flow,
      on: to,
      [flow.on]: { userId: userId ?? flow[flow.on].userId, replyId },
      // 元の流れで作り直した返事も、元の流れの物として数える。
      originalReplyIds:
        flow.on === "original" && replyId
          ? [...flow.originalReplyIds, replyId]
          : flow.originalReplyIds,
    });
    await reload();
  };

  // 元の流れに居る間の作り直しは、元の流れの返事。覚えないと切り替えた後に一覧から落ちる。
  const noteRegenerated = (turn: number, siblings: BranchSibling[]) => {
    const active = siblings.find((sibling) => sibling.active);
    if (!active) return;
    setFlow((previous) =>
      previous?.turn === turn && previous.on === "original"
        ? { ...previous, originalReplyIds: [...previous.originalReplyIds, active.id] }
        : previous,
    );
  };

  // 今居る流れの返事だけを「別の返事」に数える。
  const replyFilter = (turn: number) => {
    if (!flow || flow.turn !== turn) return undefined;
    return (id: string) => flow.originalReplyIds.includes(id) === (flow.on === "original");
  };

  return {
    edit,
    flow,
    start,
    change: (draft: string) => patch({ draft, empty: false }),
    cancel,
    submit,
    back: () => patch({ stage: "editing" }),
    commit,
    switchFlow,
    noteRegenerated,
    replyFilter,
    dropFlow: () => setFlow(null),
  };
};
