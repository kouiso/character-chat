import { useState } from "react";

import { BranchOptions } from "./branch-options";
import { SuggestionChips } from "./suggestion-chips";

// 「選択肢」の分かれ道と通常の発話候補の共存だけを引き受ける。
// 分かれ道を先に出し、閉じる・空・失敗のどれかで終わるまで通常候補は出さない（#359）。
type ChatChoiceChipsProps = {
  characterId: string;
  conversationId: string | null;
  disabled: boolean;
  version: string;
  suggestOn: boolean;
  replyStyle: "normal" | "choices";
  onPick: (text: string) => void;
};

export const ChatChoiceChips = ({
  characterId,
  conversationId,
  disabled,
  version,
  suggestOn,
  replyStyle,
  onPick,
}: ChatChoiceChipsProps) => {
  const branchEnabled = replyStyle === "choices";
  // 分かれ道の終了（閉じる・空・失敗）が分かるまでは通常候補を出さん。
  const [branchActive, setBranchActive] = useState(branchEnabled);
  return (
    <>
      {branchEnabled && (
        <BranchOptions
          characterId={characterId}
          conversationId={conversationId}
          disabled={disabled}
          version={version}
          enabled
          onActiveChange={setBranchActive}
          onPick={onPick}
        />
      )}
      <SuggestionChips
        characterId={characterId}
        conversationId={conversationId}
        disabled={disabled}
        version={version}
        enabled={suggestOn && (!branchEnabled || !branchActive)}
        onPick={onPick}
      />
    </>
  );
};
