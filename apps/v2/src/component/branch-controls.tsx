// いちばん新しい返事の下の行。別の返事の行き来と作り直し（板 TalkMore）。
import { useEffect, useState } from "react";

import { listBranchSiblings, type BranchSibling } from "../lib/branch";

import { TalkIcon } from "./talk-icon";

export const BranchControls = ({
  characterId,
  conversationId,
  turn,
  busy,
  version,
  include,
  onActivate,
  onRegenerate,
}: {
  characterId: string;
  conversationId: string;
  turn: number;
  busy: boolean;
  // 履歴を読み直すたびに変わる番号。返事の並びを取り直す合図。
  version: number;
  // 流れを分けた後は、今居る流れの返事だけを数える。
  include?: (id: string) => boolean;
  onActivate: (messageId: string) => void;
  onRegenerate: () => void;
}) => {
  const [all, setAll] = useState<BranchSibling[]>([]);
  useEffect(() => {
    let active = true;
    void listBranchSiblings(characterId, conversationId, turn, "assistant")
      .then((items) => {
        if (active) setAll(items);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [characterId, conversationId, turn, version]);

  const siblings = include ? all.filter((item) => item.active || include(item.id)) : all;
  const activeIndex = siblings.findIndex((sibling) => sibling.active);
  const activate = (index: number) => {
    const target = siblings[index];
    if (target && !target.active) onActivate(target.id);
  };
  return (
    <div className="v2-branch-controls">
      {siblings.length > 1 && (
        <span className="v2-branch-nav">
          <button
            type="button"
            aria-label="前の返事"
            disabled={busy || activeIndex <= 0}
            onClick={() => activate(activeIndex - 1)}
          >
            <TalkIcon name="back" />
          </button>
          <span className="v2-branch-label">別の返事</span>
          <span role="img" aria-label={`${siblings.length}つのうち${activeIndex + 1}つめ`}>
            {activeIndex + 1}/{siblings.length}
          </span>
          <button
            type="button"
            aria-label="次の返事"
            disabled={busy || activeIndex < 0 || activeIndex >= siblings.length - 1}
            onClick={() => activate(activeIndex + 1)}
          >
            <TalkIcon name="next" />
          </button>
        </span>
      )}
      <button type="button" onClick={onRegenerate} disabled={busy}>
        <TalkIcon name="retry" />
        再生成
      </button>
    </div>
  );
};
