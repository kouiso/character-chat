// まだ発言が無い会話の頭（板 TalkFirst 1・2）。前に話した子なら「ゆうべのつづき」、
// はじめての子なら肩書きと札を出す。
import { useEffect, useState } from "react";
import { z } from "zod";

import { loadChatHistory } from "../lib/chat-session";
import { messageLayers } from "../lib/message-layers";

import { ClockIcon } from "./screen-state";
import { TalkIcon } from "./talk-icon";
import "./talk-load-state.css";

const listSchema = z.object({ conversations: z.array(z.object({ id: z.string() })) });

type Previous = { id: string; line: string };

const lastLine = (text: string): string => {
  const spoken = messageLayers(text, false).find((layer) => layer.kind === "dialogue");
  const line = spoken?.text.trim() ?? "";
  if (!line) return "";
  return line.startsWith("「") ? line : `「${line}」`;
};

const loadPrevious = async (characterId: string, signal: AbortSignal): Promise<Previous | null> => {
  const response = await fetch(`/api/characters/${encodeURIComponent(characterId)}/conversations`, {
    signal,
  });
  if (!response.ok) return null;
  // サーバは新しい順で返す。
  const latest = listSchema.parse(await response.json()).conversations[0];
  if (!latest) return null;
  // 最後の台詞は添え物。読めなくても会話へは行けるので、札は出す。
  const history = await loadChatHistory(characterId, latest.id, signal).catch(() => null);
  const reply = history?.bubbles.findLast((bubble) => bubble.role === "assistant");
  return { id: latest.id, line: lastLine(reply?.text ?? "") };
};

const Tags = ({ tags }: { tags: string[] }) => {
  const [role, ...rest] = tags;
  if (!role) return null;
  return (
    <div className="v2-talk-first-tags">
      <span>{role}</span>
      {rest.slice(0, 3).map((tag) => (
        <span key={tag}>
          <b>#</b> <span>{tag}</span>
        </span>
      ))}
    </div>
  );
};

export const TalkFirstLead = ({
  characterId,
  characterName,
  tags = [],
}: {
  characterId: string;
  characterName: string;
  tags?: string[];
}) => {
  // undefined は調べている最中。どちらを出すか決まる前に出すと、札が入れ替わって見える。
  const [previous, setPrevious] = useState<Previous | null | undefined>(undefined);
  useEffect(() => {
    const abort = new AbortController();
    void loadPrevious(characterId, abort.signal)
      .catch(() => null)
      .then((found) => {
        if (!abort.signal.aborted) setPrevious(found);
      });
    return () => abort.abort();
  }, [characterId]);

  if (previous === undefined) return null;
  if (previous === null) return <Tags tags={tags} />;
  return (
    <a
      className="v2-talk-continue"
      aria-label={`${characterName}と、ゆうべのつづきを話す`}
      href={`/chat/${encodeURIComponent(characterId)}?conversationId=${encodeURIComponent(previous.id)}`}
    >
      <span className="v2-talk-continue-icon">
        <ClockIcon />
      </span>
      <span className="v2-talk-continue-body">
        <span className="v2-talk-continue-title">ゆうべのつづき</span>
        {previous.line && <span className="v2-talk-continue-line">{previous.line}</span>}
      </span>
      <TalkIcon name="next" />
    </a>
  );
};
