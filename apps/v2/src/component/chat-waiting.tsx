import { useEffect, useState } from "react";

import type { CreationNoticePhase } from "../lib/turn-phase";

// 待ちの知らせ（板 TalkWaiting 1・2・3）。相手の吹き出しの形をした点 3 つの泡を
// 発言の並びの中に出す。長引く時だけ泡の右に副の文を足す。
export const ChatWaiting = ({
  phase,
  opening = false,
}: {
  phase: CreationNoticePhase;
  // はじまりを書いている間（板 TalkFirst 3・4）は、板の 1 文だけを出す。
  opening?: boolean;
}) => {
  const [elapsedSeconds, setElapsedSeconds] = useState(0);

  useEffect(() => {
    const startedAt = Date.now();
    const timer = setInterval(() => {
      setElapsedSeconds(Math.max(0, Math.floor((Date.now() - startedAt) / 1000)));
    }, 1000);
    return () => clearInterval(timer);
  }, []);

  return (
    <div
      className="v2-turn-row assistant v2-turn-waiting"
      role="status"
      aria-label={opening ? "はじまりを書いています" : "返事を書いています"}
      // 画面の文言は段階で分けず「作成中」に揃える。裏側の段階は画面検証が
      // 出来事の境を確かめられるよう、見た目へ影響しない印として残す。
      data-phase={phase}
    >
      <span className="v2-turn-typing" aria-hidden="true">
        <span className="v2-typing-dot" />
        <span className="v2-typing-dot" />
        <span className="v2-typing-dot" />
      </span>
      {opening ? (
        <span className="v2-turn-waiting-sub">
          {phase === "slow" ? "少し時間がかかっています" : "はじまりを書いています"}
        </span>
      ) : (
        <>
          <span className="v2-turn-waiting-main">作成中</span>
          <span className="v2-turn-waiting-elapsed">{elapsedSeconds}秒</span>
          {phase === "slow" && (
            <span className="v2-turn-waiting-sub">少し時間がかかっています</span>
          )}
        </>
      )}
    </div>
  );
};
