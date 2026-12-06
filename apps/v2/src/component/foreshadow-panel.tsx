// 会話に結んだストーリーの伏線。reveal は解放済みだけ画面へ出す。
import { useCallback, useEffect, useState } from "react";

import {
  loadForeshadows,
  loadForeshadowUnlocks,
  relockForeshadow,
  unlockForeshadow,
  type ForeshadowUnlock,
  type StoryForeshadow,
} from "../lib/stories";

type ForeshadowPanelProps = {
  storyId: string;
  getConversationId: () => string | null;
  reloadSignal: string;
};

const loadPanel = async (
  storyId: string,
  conversationId: string,
): Promise<{ foreshadows: StoryForeshadow[]; unlocks: Map<string, ForeshadowUnlock> }> => {
  const foreshadows = await loadForeshadows(storyId);
  const grouped = await Promise.all(
    foreshadows.map((item) => loadForeshadowUnlocks(storyId, item.id, conversationId)),
  );
  const unlocks = new Map<string, ForeshadowUnlock>();
  grouped.flat().forEach((row) => unlocks.set(row.foreshadowId, row));
  return { foreshadows, unlocks };
};

const ForeshadowRow = ({
  storyId,
  item,
  unlock,
  getConversationId,
  onChanged,
}: {
  storyId: string;
  item: StoryForeshadow;
  unlock: ForeshadowUnlock | undefined;
  getConversationId: () => string | null;
  onChanged: () => void;
}) => {
  const [busy, setBusy] = useState(false);
  const toggle = () => {
    const conversationId = getConversationId();
    if (!conversationId) return;
    setBusy(true);
    const action = unlock
      ? relockForeshadow(storyId, item.id, conversationId)
      : unlockForeshadow(storyId, item.id, conversationId);
    void action.then(onChanged).finally(() => setBusy(false));
  };
  return (
    <li className="v2-foreshadow-row">
      <div>
        <strong>{item.hint}</strong>
        {unlock ? <p>{item.reveal}</p> : <p>解放条件: {item.condition}</p>}
      </div>
      <button type="button" disabled={busy} onClick={toggle}>
        {unlock ? "解放を取り消す" : "手で解放"}
      </button>
    </li>
  );
};

export const ForeshadowPanel = ({
  storyId,
  getConversationId,
  reloadSignal,
}: ForeshadowPanelProps) => {
  const [items, setItems] = useState<StoryForeshadow[] | null>(null);
  const [unlocks, setUnlocks] = useState<Map<string, ForeshadowUnlock>>(new Map());
  const [missing, setMissing] = useState(false);
  const load = useCallback(async () => {
    const conversationId = getConversationId();
    if (!conversationId) {
      setMissing(true);
      return;
    }
    setMissing(false);
    const loaded = await loadPanel(storyId, conversationId);
    setItems(loaded.foreshadows);
    setUnlocks(loaded.unlocks);
  }, [storyId, getConversationId]);
  useEffect(() => {
    void load().catch(() => setItems([]));
  }, [load, reloadSignal]);
  if (items?.length === 0) return null;
  return (
    <details className="v2-foreshadow-panel">
      <summary>
        <span>伏線</span>
        <span className="v2-talk-row-value">
          {items === null ? "読み込み中" : `${unlocks.size}/${items.length}`}
        </span>
      </summary>
      {missing && <p>会話の準備ができてから操作できます。</p>}
      {items && items.length > 0 && (
        <ul>
          {items.map((item) => (
            <ForeshadowRow
              key={item.id}
              storyId={storyId}
              item={item}
              unlock={unlocks.get(item.id)}
              getConversationId={getConversationId}
              onChanged={() => void load()}
            />
          ))}
        </ul>
      )}
    </details>
  );
};
