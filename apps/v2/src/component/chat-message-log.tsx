import {
  forwardRef,
  useCallback,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  type ReactNode,
} from "react";

import "./chat-message-log.css";

export type ChatMessageLogProps = {
  children: ReactNode;
  busy: boolean;
};

export type ChatMessageLogHandle = {
  suspendFollowLatest: () => void;
  resumeFollowLatest: () => void;
};

export const ChatMessageLog = forwardRef<ChatMessageLogHandle, ChatMessageLogProps>(
  ({ children, busy }, ref) => {
    const logRef = useRef<HTMLDivElement>(null);
    const contentRef = useRef<HTMLDivElement>(null);
    const followLatestRef = useRef(true);
    const pointerDownRef = useRef(false);
    const touchYRef = useRef<number | null>(null);

    const syncPosition = useCallback(() => {
      const log = logRef.current;
      if (!log) return;
      if (followLatestRef.current) log.scrollTop = log.scrollHeight - log.clientHeight;
    }, []);
    // 全体が収まる短い会話では移動が起きないため、追従を止めると次の返信だけが
    // 見えにくくなる。動ける長さがある時だけ、利用者が選んだ移動として追従を止める。
    // 位置では判定せん。ブラウザは操作の通知より先に送り終えることがあり、
    // 一気に先頭まで送ると 0 を見て追従が残り、下へ引き戻してしまう。
    const suspendFollowLatest = useCallback(() => {
      const log = logRef.current;
      if (!log || log.scrollHeight <= log.clientHeight) return;
      followLatestRef.current = false;
    }, []);
    const resumeFollowLatest = useCallback(() => {
      followLatestRef.current = true;
      syncPosition();
    }, [syncPosition]);
    useImperativeHandle(ref, () => ({ suspendFollowLatest, resumeFollowLatest }), [
      suspendFollowLatest,
      resumeFollowLatest,
    ]);

    useLayoutEffect(syncPosition, [children, syncPosition]);

    useLayoutEffect(() => {
      const log = logRef.current;
      if (!log || typeof ResizeObserver === "undefined") return;
      const observer = new ResizeObserver(syncPosition);
      observer.observe(log);
      if (contentRef.current) observer.observe(contentRef.current);
      return () => observer.disconnect();
    }, [syncPosition]);

    useLayoutEffect(() => {
      const log = logRef.current;
      if (!log) return;
      const onKeyDown = (event: KeyboardEvent) => {
        if (
          ["ArrowUp", "PageUp", "Home"].includes(event.key) ||
          (event.key === " " && event.shiftKey)
        )
          suspendFollowLatest();
      };
      log.addEventListener("keydown", onKeyDown);
      return () => log.removeEventListener("keydown", onKeyDown);
    }, [suspendFollowLatest]);

    const updateFollowLatest = () => {
      const log = logRef.current;
      if (!log) return;
      // 回転後の遅延scrollもtrustedになるため、入力なしでは追従の意図を解除しない。
      if (followLatestRef.current && !pointerDownRef.current) {
        syncPosition();
        return;
      }
      followLatestRef.current = log.scrollHeight - log.clientHeight - log.scrollTop <= 16;
    };

    return (
      <div
        ref={logRef}
        className="v2-chat-log v2-message-log"
        role="log"
        aria-label="会話のメッセージ"
        aria-busy={busy}
        tabIndex={0}
        onScroll={updateFollowLatest}
        onWheel={(event) => {
          if (event.deltaY < 0) suspendFollowLatest();
        }}
        onTouchStart={(event) => {
          touchYRef.current = event.touches[0]?.clientY ?? null;
        }}
        onTouchMove={(event) => {
          const y = event.touches[0]?.clientY ?? null;
          if (y !== null && touchYRef.current !== null && y > touchYRef.current)
            suspendFollowLatest();
          touchYRef.current = y;
        }}
        onTouchEnd={() => {
          touchYRef.current = null;
        }}
        onTouchCancel={() => {
          touchYRef.current = null;
        }}
        onPointerDown={() => {
          pointerDownRef.current = true;
        }}
        onPointerUp={() => {
          pointerDownRef.current = false;
        }}
        onPointerCancel={() => {
          pointerDownRef.current = false;
        }}
        onPointerLeave={() => {
          pointerDownRef.current = false;
        }}
      >
        <div ref={contentRef} className="v2-message-log-content">
          {children}
        </div>
      </div>
    );
  },
);
ChatMessageLog.displayName = "ChatMessageLog";
