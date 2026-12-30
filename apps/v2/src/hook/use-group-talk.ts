// グループの会話の送受信。返事は 1 人分ずつ届き、失敗しても打った文と届いた返事は残す。
import { useEffect, useRef, useState } from "react";

import { z } from "zod";

import { readGroupEvents, type GroupEvent } from "../lib/group-event";
import {
  chooseGroupReply,
  postGroupTurn,
  readErrorMessage,
  type GroupTurnRequest,
} from "../lib/groups";

import type { GroupView } from "../server/api-group";

export type TalkMessage = {
  key: string;
  // 保存される前の利用者の発言は null
  turn: number | null;
  speakerId: string | null;
  content: string;
};

export type TalkPhase =
  | { kind: "idle" }
  | { kind: "waiting"; speakerId: string | null }
  | { kind: "send_failed" | "offline" | "rejected"; note?: string }
  | { kind: "reply_failed"; failed: string[]; arrived: string[] }
  | { kind: "stopped"; speakerId: string | null };

export type Variants = { turn: number; list: string[]; index: number };

const SLOW_MS = 5000;

// 読み直しで使うのは発言の並びだけ
const savedSchema = z.object({
  messages: z.array(
    z.object({
      turn: z.number(),
      speakerCharacterId: z.string().nullable(),
      content: z.string(),
    }),
  ),
});
type SavedMessage = z.infer<typeof savedSchema>["messages"][number];

const fromView = (messages: SavedMessage[]): TalkMessage[] =>
  messages.map((m) => ({
    key: `turn-${m.turn}`,
    turn: m.turn,
    speakerId: m.speakerCharacterId,
    content: m.content,
  }));

const useSlow = (waiting: boolean, speakerId: string | null) => {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    setSlow(false);
    if (!waiting) return;
    const timer = setTimeout(() => setSlow(true), SLOW_MS);
    return () => clearTimeout(timer);
  }, [waiting, speakerId]);
  return slow;
};

const withReply = (
  messages: TalkMessage[],
  event: Extract<GroupEvent, { type: "reply" }>,
): TalkMessage[] => {
  const next = {
    key: `turn-${event.turn}`,
    turn: event.turn,
    speakerId: event.characterId,
    content: event.text,
  };
  return messages.some((m) => m.turn === event.turn)
    ? messages.map((m) => (m.turn === event.turn ? next : m))
    : [...messages, next];
};

const addVariant = (
  current: Variants | null,
  turn: number,
  before: string,
  after: string,
): Variants => {
  const list = current?.turn === turn ? current.list : [before];
  return { turn, list: [...list, after], index: list.length };
};

type Updates = {
  setMessages: (update: (prev: TalkMessage[]) => TalkMessage[]) => void;
  setPhase: (phase: TalkPhase) => void;
  setVariants: (update: (prev: Variants | null) => Variants | null) => void;
};

type Progress = {
  failed: string[];
  arrived: string[];
  speaking: string | null;
  done: boolean;
  // 作り直しの前の返事
  before: TalkMessage | undefined;
};

const applyUser = ({ setMessages, setVariants }: Updates, turn: number, rewindTo = Infinity) => {
  setVariants(() => null);
  setMessages((prev) =>
    prev
      .filter((m) => m.turn === null || m.turn < rewindTo)
      .map((m) => (m.turn === null ? { ...m, key: `turn-${turn}`, turn } : m)),
  );
};

const applyReply = (
  { setMessages, setVariants }: Updates,
  progress: Progress,
  event: Extract<GroupEvent, { type: "reply" }>,
) => {
  const { before } = progress;
  if (before?.turn === event.turn) {
    setVariants((prev) => addVariant(prev, event.turn, before.content, event.text));
    progress.before = { ...before, content: event.text };
  } else setVariants(() => null);
  setMessages((prev) => withReply(prev, event));
  progress.arrived.push(event.characterId);
  progress.speaking = null;
};

const applyEvent = (
  updates: Updates,
  progress: Progress,
  event: GroupEvent,
  request: GroupTurnRequest,
) => {
  switch (event.type) {
    case "user":
      applyUser(updates, event.turn, request.rewindTo);
      break;
    case "speaker":
      progress.speaking = event.characterId;
      updates.setPhase({ kind: "waiting", speakerId: event.characterId });
      break;
    case "reply":
      applyReply(updates, progress, event);
      break;
    case "failed":
      progress.failed.push(event.characterId);
      progress.speaking = null;
      break;
    case "done":
      progress.done = true;
  }
};

const newProgress = (before: TalkMessage | undefined): Progress => ({
  failed: [],
  arrived: [],
  speaking: null,
  done: false,
  before,
});

// progress は呼び出し側が持つ。途中で読めなくなっても、届いた分が分かる
const consume = async (
  updates: Updates,
  progress: Progress,
  body: ReadableStream<Uint8Array>,
  request: GroupTurnRequest,
) => {
  for await (const event of readGroupEvents(body)) {
    applyEvent(updates, progress, event, request);
  }
};

// まだ話し終えていない子は、届かなかった子に数える
const unfinished = ({ failed, speaking }: Progress) => (speaking ? [...failed, speaking] : failed);

// 応答が始まらなかった時の状態。本文が無ければ発言は関係ないので、返事の失敗にする
const rejection = async (res: Response, request: GroupTurnRequest): Promise<TalkPhase> => {
  if (res.status === 422) return { kind: "rejected", note: await readErrorMessage(res) };
  if (request.content !== undefined) return { kind: "send_failed" };
  return { kind: "reply_failed", failed: request.speakers ?? [], arrived: [] };
};

export const useGroupTalk = (groupId: string, view: GroupView) => {
  const [messages, setMessages] = useState(() => fromView(view.messages));
  const [phase, setPhase] = useState<TalkPhase>({ kind: "idle" });
  const [variants, setVariants] = useState<Variants | null>(null);
  // 同じ描画の間の二度押しは state では防げない
  const running = useRef<AbortController | null>(null);
  const lastRequest = useRef<GroupTurnRequest>({});
  const slow = useSlow(phase.kind === "waiting", phase.kind === "waiting" ? phase.speakerId : null);
  const updates = { setMessages, setPhase, setVariants };

  useEffect(() => () => running.current?.abort(), []);

  // 途中で切れた・止めた時は、サーバに残った物へ合わせる
  const reload = async () => {
    const res = await fetch(`/api/groups/${encodeURIComponent(groupId)}/messages`).catch(
      () => null,
    );
    if (!res?.ok) return null;
    const saved = savedSchema.safeParse(await res.json().catch(() => null));
    if (!saved.success) return null;
    setMessages(fromView(saved.data.messages));
    return saved.data.messages;
  };

  // 応答を受け取れなかった・途中で切れた時
  const recover = async (request: GroupTurnRequest, progress: Progress | null) => {
    if (!progress && request.content !== undefined) {
      setPhase({ kind: "send_failed" });
      return;
    }
    await reload();
    if (!progress) {
      setPhase({ kind: "reply_failed", failed: request.speakers ?? [], arrived: [] });
      return;
    }
    const failed = unfinished(progress);
    const { arrived } = progress;
    // 次の子が始まる前に切れた時は、誰が残っているか分からないので送り直しを出さない
    setPhase(
      failed.length === 0 && arrived.length > 0
        ? { kind: "idle" }
        : { kind: "reply_failed", failed, arrived },
    );
  };

  const exchange = async (request: GroupTurnRequest, signal: AbortSignal) => {
    let progress: Progress | null = null;
    try {
      const res = await postGroupTurn(groupId, request, signal);
      if (!res.ok || !res.body) {
        setPhase(await rejection(res, request));
        return;
      }
      progress = newProgress(request.regenerate ? messages.at(-1) : undefined);
      await consume(updates, progress, res.body, request);
      if (signal.aborted) return;
      if (!progress.done) {
        await recover(request, progress);
        return;
      }
      const { failed, arrived } = progress;
      setPhase(failed.length > 0 ? { kind: "reply_failed", failed, arrived } : { kind: "idle" });
    } catch {
      if (!signal.aborted) await recover(request, progress);
    }
  };

  const run = async (request: GroupTurnRequest) => {
    if (running.current) return;
    lastRequest.current = request;
    const { content } = request;
    if (content !== undefined) {
      setMessages((prev) => [
        ...prev.filter((m) => m.turn !== null),
        { key: "pending", turn: null, speakerId: null, content },
      ]);
    }
    if (!navigator.onLine) {
      setPhase({ kind: content === undefined ? "idle" : "offline" });
      return;
    }
    const abort = new AbortController();
    running.current = abort;
    setPhase({ kind: "waiting", speakerId: null });
    await exchange(request, abort.signal);
    if (running.current === abort) running.current = null;
  };

  // 戻り値は、保存される前に止めた時に入力欄へ返す文と書き直しの印
  const stop = async () => {
    const abort = running.current;
    if (!abort) return null;
    const speakerId = phase.kind === "waiting" ? phase.speakerId : null;
    abort.abort();
    running.current = null;
    setPhase({ kind: "stopped", speakerId });
    const pending = messages.find((m) => m.turn === null);
    if (!pending) return null;
    // 応答の前に止めた時は、保存されたか分からないので読み直して確かめる
    const { rewindTo } = lastRequest.current;
    // 書き直しで消える発言は数えない
    const lastTurn = Math.max(
      0,
      ...messages.map((m) => m.turn ?? 0).filter((turn) => turn < (rewindTo ?? Infinity)),
    );
    const saved = await reload();
    const kept = saved?.some((m) => m.turn > lastTurn && m.content === pending.content);
    if (kept) return null;
    setMessages((prev) => prev.filter((m) => m.turn !== null));
    return { content: pending.content, rewindTo };
  };

  const retry = () => {
    if (phase.kind === "reply_failed") {
      const { regenerate, mood } = lastRequest.current;
      const speakers = phase.failed.length > 0 ? phase.failed : undefined;
      void run(regenerate ? { regenerate, mood } : { speakers, mood });
    } else void run(lastRequest.current);
  };

  // 送れなかった発言を引っ込めて、打った文を返す
  const withdraw = () => {
    const pending = messages.find((m) => m.turn === null);
    setMessages((prev) => prev.filter((m) => m.turn !== null));
    setPhase({ kind: "idle" });
    return { content: pending?.content ?? "", rewindTo: lastRequest.current.rewindTo };
  };

  const chooseVariant = async (index: number) => {
    const content = variants?.list[index];
    if (!variants || content === undefined || running.current) return;
    const { turn } = variants;
    await chooseGroupReply(groupId, turn, content);
    setVariants({ ...variants, index });
    setMessages((prev) => prev.map((m) => (m.turn === turn ? { ...m, content } : m)));
  };

  // 送れていない発言がある間は、次を送ると消えてしまうので受け付けない
  const blocked = ["waiting", "send_failed", "offline", "rejected"].includes(phase.kind);

  return { messages, phase, slow, variants, blocked, run, stop, retry, withdraw, chooseVariant };
};
