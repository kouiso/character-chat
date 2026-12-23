// 「はじめから話す」の確かめと、始められなかった時の枠（板 TalkMenu 9・10）。
import { useRef, useState } from "react";

import { TurnFailureBox } from "./chat-turn-failure";
import { ConfirmSheet } from "./confirm-sheet";

// 画面側の移り方を渡されない時は、新しい会話の鍵を付けて開き直す。
const reloadAsNewChat = async (characterId: string) => {
  window.location.assign(`/chat/${encodeURIComponent(characterId)}?newChat=${crypto.randomUUID()}`);
};

export const useTalkRestart = (characterId: string, onRestart?: () => Promise<void>) => {
  const restart = onRestart ?? (() => reloadAsNewChat(characterId));
  const [state, setState] = useState<"idle" | "confirm" | "starting" | "failed">("idle");
  const running = useRef(false);

  const run = () => {
    if (running.current) return;
    running.current = true;
    setState("starting");
    void restart()
      .then(() => setState("idle"))
      .catch(() => setState("failed"))
      .finally(() => {
        running.current = false;
      });
  };

  return {
    ask: () => setState("confirm"),
    sheet:
      state === "confirm" ? (
        <ConfirmSheet
          title="はじめから話します。よろしいですか？"
          onDismiss={() => setState("idle")}
          actions={
            <>
              <button type="button" className="v2-confirm-cancel" onClick={() => setState("idle")}>
                やめる
              </button>
              <button type="button" className="v2-confirm-keep" onClick={run}>
                はじめから話す
              </button>
            </>
          }
        >
          <p className="v2-confirm-body">今までの会話は履歴に残ります。</p>
        </ConfirmSheet>
      ) : null,
    card:
      state === "failed" || state === "starting" ? (
        <RestartFailure starting={state === "starting"} onRetry={run} />
      ) : null,
  };
};

// 1 回目の実行中は何も出さず、失敗した後のやり直し中だけ枠を残して二度押しを止める。
const RestartFailure = ({ starting, onRetry }: { starting: boolean; onRetry: () => void }) => {
  const failedOnce = useRef(!starting);
  if (!starting) failedOnce.current = true;
  if (!failedOnce.current) return null;
  return (
    <TurnFailureBox
      primary="はじめから話せませんでした。"
      secondary="いまの会話は残っています。"
      actions={[{ label: "もう一度", onClick: onRetry, retry: true, disabled: starting }]}
    />
  );
};
