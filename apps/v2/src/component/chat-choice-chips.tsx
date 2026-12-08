import { useCallback, useState } from "react";

import { BranchOptions } from "./branch-options";
import type { ReplyStyle } from "../server/user-settings";
import { SuggestionChips } from "./suggestion-chips";

// 「選択肢」の分かれ道と通常の発話候補の共存だけを引き受ける。
// 分かれ道を先に出し、閉じる・空・失敗のどれかで終わるまで通常候補は出さない（#359）。
type ChatChoiceChipsProps = {
  characterId: string;
  conversationId: string | null;
  disabled: boolean;
  version: string;
  choicesReady: boolean;
  suggestOn: boolean;
  replyStyle: ReplyStyle;
  onPick: (text: string) => void;
};

export const ChatChoiceChips = ({
  characterId,
  conversationId,
  disabled,
  version,
  choicesReady,
  suggestOn,
  replyStyle,
  onPick,
}: ChatChoiceChipsProps) => {
  const branchEnabled = choicesReady && replyStyle === "choices";
  // version が進んだ直後の1描画でも通常候補を出さんよう、占有状態は version と対で持つ。
  // 古い version の終了報告を新しい返事へ適用しないためでもある。
  const [branchState, setBranchState] = useState({ version, active: true });
  const rememberBranchActive = useCallback(
    (active: boolean) => setBranchState({ version, active }),
    [version],
  );
  const branchActive = branchEnabled && (branchState.version !== version || branchState.active);
  return (
    <>
      {branchEnabled && (
        <BranchOptions
          characterId={characterId}
          conversationId={conversationId}
          disabled={disabled}
          version={version}
          enabled
          onActiveChange={rememberBranchActive}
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
