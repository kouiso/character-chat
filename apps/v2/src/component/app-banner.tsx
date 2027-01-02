// 更新と追加の帯（板 Notifications）。更新の帯は会話の外でだけ出し、
// 新しい Service Worker への入れ替えは押された時にだけ行う。
import { Capacitor } from "@capacitor/core";
import { useRouterState } from "@tanstack/react-router";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";

import { replyInFlight, subscribeReplyActivity } from "../lib/reply-activity";

import { hidesTabBar } from "./app-tab-bar";

import "./app-banner.css";

// 入れ替えの合図がこの時間で返らなければ失敗として扱い、押し直せるようにする。
export const UPDATE_TIMEOUT_MS = 10_000;
const INSTALL_DISMISSED_KEY = "v2-install-notice-dismissed";

// iOS はホーム画面に追加してからでないと通知を受け取れない。
export const needsInstall = (): boolean => {
  if (typeof navigator === "undefined" || Capacitor.isNativePlatform()) return false;
  // iPadOS は Mac を名乗るので、指で触れるかで見分ける。
  const ios =
    /iPhone|iPad|iPod/.test(navigator.userAgent) ||
    (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
  if (!ios) return false;
  const standalone =
    Reflect.get(navigator, "standalone") === true ||
    (typeof window.matchMedia === "function" &&
      window.matchMedia("(display-mode: standalone)").matches);
  return !standalone;
};

const Icon = ({ size, children }: { size: number; children: React.ReactNode }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.75"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    {children}
  </svg>
);

const CloseIcon = () => (
  <Icon size={20}>
    <path d="M6 6l12 12" />
    <path d="M18 6L6 18" />
  </Icon>
);

const StepArrow = () => (
  <span className="v2-howto-arrow" aria-hidden="true">
    <Icon size={18}>
      <path d="M5 12h14" />
      <path d="M13 6l6 6-6 6" />
    </Icon>
  </span>
);

const Step = ({ icon, children }: { icon: React.ReactNode; children: React.ReactNode }) => (
  <div className="v2-howto-step">
    <span className="v2-howto-step-icon" aria-hidden="true">
      <Icon size={24}>{icon}</Icon>
    </span>
    <span className="v2-howto-step-label">{children}</span>
  </div>
);

export const HowToSheet = ({ onClose }: { onClose: () => void }) => (
  <div className="v2-howto-overlay" onClick={onClose}>
    <div
      className="v2-howto-sheet"
      role="dialog"
      aria-label="ホーム画面に追加"
      onClick={(event) => event.stopPropagation()}
    >
      <span className="v2-howto-grabber" />
      <div className="v2-howto-head">
        <h2>ホーム画面に追加</h2>
        <button
          type="button"
          className="v2-howto-close"
          aria-label="追加のしかたを閉じる"
          onClick={onClose}
        >
          <CloseIcon />
        </button>
      </div>
      <div
        className="v2-howto-steps"
        role="img"
        aria-label="共有、ホーム画面に追加、燈をひらく の順"
      >
        <Step
          icon={
            <>
              <path d="M12 15V4" />
              <path d="M8 8l4-4 4 4" />
              <path d="M7 11H6a1 1 0 0 0-1 1v7a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-7a1 1 0 0 0-1-1h-1" />
            </>
          }
        >
          共有
        </Step>
        <StepArrow />
        <Step
          icon={
            <>
              <rect x="4" y="4" width="16" height="16" rx="4" />
              <path d="M12 8.5v7" />
              <path d="M8.5 12h7" />
            </>
          }
        >
          ホーム画面に
          <br />
          追加
        </Step>
        <StepArrow />
        <Step
          icon={
            <>
              <path d="M9 17h6" />
              <path d="M10 20h4" />
              <path d="M8.5 14a6 6 0 1 1 7 0c-.6.5-1 1.2-1 2v1h-5v-1c0-.8-.4-1.5-1-2z" />
            </>
          }
        >
          燈をひらく
        </Step>
      </div>
      <p className="v2-howto-note">
        共有から「ホーム画面に追加」を選びます。
        <br />
        追加した燈から開くと、通知が届きます。
      </p>
    </div>
  </div>
);

// ホームの中に置く追加の案内。閉じた端末では出し直さない。
export const InstallNotice = () => {
  // 端末の判定はブラウザでしかできないので、載ってから出す。
  const [visible, setVisible] = useState(false);
  const [howTo, setHowTo] = useState(false);
  useEffect(() => {
    setVisible(needsInstall() && localStorage.getItem(INSTALL_DISMISSED_KEY) !== "1");
  }, []);
  if (!visible) return null;
  return (
    <>
      <div className="v2-install-notice" role="note">
        <span className="v2-install-notice-text">通知を受け取るには</span>
        <button type="button" className="v2-banner-action" onClick={() => setHowTo(true)}>
          追加のしかた
        </button>
        <button
          type="button"
          className="v2-howto-close"
          aria-label="案内を閉じる"
          onClick={() => {
            localStorage.setItem(INSTALL_DISMISSED_KEY, "1");
            setVisible(false);
          }}
        >
          <CloseIcon />
        </button>
      </div>
      {howTo && <HowToSheet onClose={() => setHowTo(false)} />}
    </>
  );
};

// 会話の画面では帯が入力欄に重なるので出さない。
const inConversation = (path: string) =>
  path === "/chat" || path.startsWith("/chat/") || /^\/groups\/[^/]+/.test(path);

// この画面の版。build を通らない場（dev・試験）には無い。
declare const __APP_BUILD_ID__: string | undefined;

const BUILD_ASK_MS = 500;

// 待っている Service Worker に版を聞く。答えない古い版は null。
const buildIdOf = (worker: ServiceWorker) =>
  new Promise<string | null>((resolve) => {
    const channel = new MessageChannel();
    const done = (id: string | null) => {
      clearTimeout(timer);
      channel.port1.close();
      resolve(id);
    };
    const timer = setTimeout(() => done(null), BUILD_ASK_MS);
    channel.port1.onmessage = (event) => done(typeof event.data === "string" ? event.data : null);
    worker.postMessage({ type: "BUILD_ID" }, [channel.port2]);
  });

// 通知を使わない人にも更新が届くように、開いた時に登録する。
const registrationOf = (container: ServiceWorkerContainer) =>
  "register" in container && !Capacitor.isNativePlatform()
    ? container.register("/sw.js")
    : container.getRegistration();

// 入れ替えを待っている Service Worker を見張る。
const useWaitingWorker = () => {
  const registrationRef = useRef<ServiceWorkerRegistration | null>(null);
  const [waiting, setWaiting] = useState(false);
  useEffect(() => {
    const container = typeof navigator === "undefined" ? undefined : navigator.serviceWorker;
    if (!container) return;
    const stop = new AbortController();
    const watch = async () => {
      const registration = await registrationOf(container);
      if (!registration || stop.signal.aborted) return;
      registrationRef.current = registration;
      const check = async () => {
        const worker = registration.waiting;
        // 初回の登録（まだ何も受け持っていない）は更新ではない。
        if (!worker || !container.controller) return setWaiting(false);
        const own = typeof __APP_BUILD_ID__ === "string" ? __APP_BUILD_ID__ : null;
        // 読み込み直した画面はもう新しい版。待っているのが同じ版なら知らせない。
        const same = own !== null && (await buildIdOf(worker)) === own;
        if (!stop.signal.aborted) setWaiting(!same);
      };
      const follow = () => {
        registration.installing?.addEventListener("statechange", () => void check(), {
          signal: stop.signal,
        });
      };
      void check();
      follow();
      registration.addEventListener("updatefound", follow, { signal: stop.signal });
      // ホーム画面から開いたままの端末は読み直さないので、戻った時に新しい版を確かめる。
      document.addEventListener(
        "visibilitychange",
        () => {
          if (document.visibilityState === "visible") void registration.update?.().catch(() => {});
        },
        { signal: stop.signal },
      );
    };
    // 見張れなくても画面の操作には影響しないので、帯を出さないだけにする。
    void watch().catch(() => {});
    return () => stop.abort();
  }, []);
  return { waiting, registrationRef };
};

type UpdatePhase = "ready" | "updating" | "failed";

const reloadPage = () => window.location.reload();

export const AppBanner = ({ reload = reloadPage }: { reload?: () => void }) => {
  const path = useRouterState({ select: (state) => state.location.pathname });
  const streaming = useSyncExternalStore(subscribeReplyActivity, replyInFlight, () => false);
  const { waiting, registrationRef } = useWaitingWorker();
  const [phase, setPhase] = useState<UpdatePhase>("ready");
  const cancelRef = useRef<() => void>(() => {});
  useEffect(() => () => cancelRef.current(), []);

  const update = () => {
    cancelRef.current();
    const worker = registrationRef.current?.waiting;
    // ほかのタブが先に入れ替えた後は待つ相手がいないので、読み直すだけでよい。
    if (!worker) {
      reload();
      return;
    }
    setPhase("updating");
    const container = navigator.serviceWorker;
    const stop = new AbortController();
    const timer = setTimeout(() => {
      stop.abort();
      setPhase("failed");
    }, UPDATE_TIMEOUT_MS);
    cancelRef.current = () => {
      clearTimeout(timer);
      stop.abort();
    };
    container.addEventListener(
      "controllerchange",
      () => {
        cancelRef.current();
        reload();
      },
      { signal: stop.signal, once: true },
    );
    try {
      worker.postMessage({ type: "SKIP_WAITING" });
    } catch {
      cancelRef.current();
      setPhase("failed");
    }
  };

  if (!waiting || inConversation(path)) return null;

  const view = {
    ready: streaming
      ? { text: "返事が届いたら、更新できます", action: null }
      : { text: "アプリが更新されました", action: "今すぐ更新" },
    updating: { text: "更新しています", action: null },
    failed: { text: "アプリを更新できませんでした", action: streaming ? null : "もう一度" },
  }[phase];

  return (
    <div className={`v2-update-banner${hidesTabBar(path) ? " is-bottom" : ""}`} role="status">
      <span className="v2-update-banner-text">{view.text}</span>
      {view.action && (
        <button type="button" className="v2-banner-action" onClick={update}>
          {view.action}
        </button>
      )}
    </div>
  );
};
