import { Fragment, useEffect, useRef, useState, type ReactNode } from "react";

import { listAvatarCandidates, type AvatarCandidate } from "../lib/avatar-album";
import {
  checkAvatarFile,
  chooseAvatarImage,
  drawAvatar,
  uploadAvatarFile,
  AvatarRequestError,
  type AvatarLook,
} from "../lib/avatar-client";
import { avatarUrl, unsavedAvatarUrl } from "../lib/avatar-url";

import { AlertIcon } from "./screen-state";

// 画像 1 枚の生成がこれを超えたら「まだ描いています」に替える
export const AVATAR_DRAW_SLOW_MS = 15_000;

const PickerSheet = ({
  title,
  onClose,
  children,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
}) => (
  <div className="v2-edit-scrim">
    <div className="v2-edit-sheet" role="dialog" aria-label={title}>
      <div className="v2-edit-sheet-head">
        <h2>{title}</h2>
        <button type="button" aria-label={`${title}を閉じる`} onClick={onClose}>
          ×
        </button>
      </div>
      {children}
    </div>
  </div>
);

const AvatarAlbumSheet = ({
  characterId,
  name,
  sending,
  onClose,
  onDraw,
  onChoose,
}: {
  characterId: string;
  name: string;
  sending: boolean;
  onClose: () => void;
  onDraw: () => void;
  onChoose: (item: AvatarCandidate) => void;
}) => {
  const [album, setAlbum] = useState<"loading" | "failed" | AvatarCandidate[]>("loading");
  const [picked, setPicked] = useState<AvatarCandidate | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let alive = true;
    listAvatarCandidates(characterId).then(
      (items) => alive && setAlbum(items),
      () => alive && setAlbum("failed"),
    );
    return () => {
      alive = false;
    };
  }, [characterId, attempt]);

  const images = `${name}の画像`;
  return (
    <PickerSheet title="アルバムから選ぶ" onClose={onClose}>
      {album === "loading" && (
        <div className="v2-edit-skeleton" role="status" aria-label="読み込んでいます" />
      )}
      {album === "failed" && (
        <div className="v2-edit-card" role="alert">
          <span className="v2-edit-card-icon">
            <AlertIcon />
          </span>
          <span className="v2-edit-card-text">アルバムを読み込めませんでした。</span>
          <button
            type="button"
            className="v2-edit-surface"
            onClick={() => {
              setAlbum("loading");
              setAttempt((value) => value + 1);
            }}
          >
            もう一度
          </button>
        </div>
      )}
      {Array.isArray(album) && album.length === 0 && (
        <>
          <p>この子の画像は、まだありません。</p>
          <p className="v2-edit-note">トークで画像をもらうと、ここで選べます。</p>
          <button type="button" className="v2-edit-surface" onClick={onDraw}>
            描き直す
          </button>
        </>
      )}
      {Array.isArray(album) && album.length > 0 && (
        <>
          <div className="v2-edit-album" role="group" aria-label={images}>
            {album.map((item) => (
              <button
                key={item.messageId}
                type="button"
                aria-pressed={picked?.messageId === item.messageId}
                aria-label={images}
                onClick={() => setPicked(item)}
              >
                <img src={item.imageUrl} alt="" loading="lazy" />
              </button>
            ))}
          </div>
          <p className="v2-edit-note">選んだ画像を、丸く切り抜いて顔にします。</p>
          <button
            type="button"
            className="v2-edit-surface"
            disabled={!picked || sending}
            onClick={() => picked && onChoose(picked)}
          >
            これにする
          </button>
        </>
      )}
    </PickerSheet>
  );
};

const currentAvatarSrc = ({
  characterId,
  savedAvatarRef,
  avatarRef,
  preview,
}: {
  characterId?: string;
  savedAvatarRef: string | null;
  avatarRef: string | null;
  preview: string | null;
}): string | null => {
  if (avatarRef && avatarRef === savedAvatarRef && characterId) {
    return avatarUrl(characterId, avatarRef);
  }
  return preview ?? unsavedAvatarUrl(characterId, avatarRef);
};

type Panel = "menu" | "album" | null;
type DrawState = "idle" | "drawing" | "slow" | "failed" | "stopped" | "no-look";
type SendError = { message: string; retry: (() => void) | null };

const DrawProblem = ({
  noLook,
  reason,
  onPress,
}: {
  noLook: boolean;
  // 直せる理由（18歳未満の確認）はサーバの文をそのまま出す
  reason: string | null;
  onPress: () => void;
}) => (
  <div className="v2-edit-card" role="alert">
    <span className="v2-edit-card-icon">
      <AlertIcon />
    </span>
    <span className="v2-edit-card-text">
      <span>{noLook ? "顔を描けません。" : "顔を描けませんでした。"}</span>
      <span className="v2-edit-card-note">
        {noLook ? "「絵の見た目」が、まだ空です。" : (reason ?? "いまの顔は残っています。")}
      </span>
    </span>
    <button type="button" className="v2-edit-surface" onClick={onPress}>
      {noLook ? "絵の見た目を入れる" : "もう一度"}
    </button>
  </div>
);

const DrawWaiting = ({ slow, onStop }: { slow: boolean; onStop: () => void }) => (
  <div className="v2-edit-wait" role="status">
    <span>{slow ? "まだ描いています" : "顔を描いています"}</span>
    <button type="button" aria-label="顔を描くのを止める" onClick={onStop}>
      止める
    </button>
    {slow && <div className="v2-edit-note">このまま待てます。</div>}
  </div>
);

const DrawStatus = ({
  state,
  reason,
  onStop,
  onDraw,
  onNeedLook,
}: {
  reason: string | null;
  state: DrawState;
  onStop: () => void;
  onDraw: () => void;
  onNeedLook: () => void;
}) => {
  if (state === "idle") return null;
  if (state === "drawing" || state === "slow") {
    return <DrawWaiting slow={state === "slow"} onStop={onStop} />;
  }
  if (state === "stopped") {
    return (
      <div className="v2-edit-wait" role="status">
        <span>顔を描くのを止めました</span>
        <button type="button" onClick={onDraw}>
          もう一度描く
        </button>
      </div>
    );
  }
  const noLook = state === "no-look";
  return <DrawProblem noLook={noLook} reason={reason} onPress={noLook ? onNeedLook : onDraw} />;
};

const AvatarMenu = ({
  canAlbum,
  hasAvatar,
  onClose,
  onUpload,
  onDraw,
  onAlbum,
  onClear,
}: {
  canAlbum: boolean;
  hasAvatar: boolean;
  onClose: () => void;
  onUpload: () => void;
  onDraw: () => void;
  onAlbum: () => void;
  onClear: () => void;
}) => (
  <PickerSheet title="顔を変える" onClose={onClose}>
    <button type="button" className="v2-edit-surface" onClick={onUpload}>
      自分の画像を使う
    </button>
    <button type="button" className="v2-edit-surface" onClick={onDraw}>
      描き直す
    </button>
    <button type="button" className="v2-edit-surface" disabled={!canAlbum} onClick={onAlbum}>
      アルバムから選ぶ
    </button>
    {!canAlbum && <p className="v2-edit-note">アルバムは、この子を保存したあとに選べます。</p>}
    {hasAvatar && (
      <button type="button" className="v2-edit-surface" onClick={onClear}>
        顔を外す
      </button>
    )}
  </PickerSheet>
);

const SendStatus = ({ sending, error }: { sending: boolean; error: SendError | null }) => (
  <>
    {sending && (
      <div className="v2-edit-wait" role="status">
        顔を送っています
      </div>
    )}
    {error && (
      <div className="v2-edit-card" role="alert">
        <span className="v2-edit-card-icon">
          <AlertIcon />
        </span>
        <span className="v2-edit-card-text">
          {/* 板は理由の 1 文目を 1 行にするので、サーバの文は文ごとに行を分ける */}
          <span>
            {error.message.split(/(?<=。)/).map((sentence, index) => (
              <Fragment key={sentence}>
                {index > 0 && <br />}
                {sentence}
              </Fragment>
            ))}
          </span>
        </span>
        {error.retry && (
          <button type="button" className="v2-edit-surface" onClick={error.retry}>
            もう一度
          </button>
        )}
      </div>
    )}
  </>
);

const SEND_FAILED = "顔を送れませんでした。";

// サーバ側の失敗（5xx）は板の 1 文だけを出す。断られた理由と届かなかった時の文はそのまま出す。
const sendFailure = (cause: unknown): string =>
  cause instanceof AvatarRequestError && (cause.status ?? 0) < 500 ? cause.message : SEND_FAILED;

// 顔の「描き直す」。止めた後や画面を離れた後に返った絵は使わない。
const useAvatarDraw = (
  characterId: string | undefined,
  onDrawn: (ref: string) => void,
  onBusyChange?: (busy: boolean) => void,
) => {
  const [state, setState] = useState<DrawState>("idle");
  const running = useRef<AbortController | null>(null);
  const [reason, setReason] = useState<string | null>(null);

  useEffect(() => () => running.current?.abort(), []);
  useEffect(() => {
    if (state !== "drawing") return;
    const timer = window.setTimeout(() => setState("slow"), AVATAR_DRAW_SLOW_MS);
    return () => window.clearTimeout(timer);
  }, [state]);

  const start = async (look: AvatarLook) => {
    if (!Object.values(look).some((value) => value.trim())) {
      setState("no-look");
      return;
    }
    const controller = new AbortController();
    running.current = controller;
    setReason(null);
    setState("drawing");
    onBusyChange?.(true);
    try {
      const ref = await drawAvatar(characterId, look, controller.signal);
      if (controller.signal.aborted) return;
      onDrawn(ref);
      setState("idle");
    } catch (cause) {
      if (controller.signal.aborted) return;
      if (cause instanceof AvatarRequestError && cause.status === 422) setReason(cause.message);
      setState("failed");
    } finally {
      if (running.current === controller) onBusyChange?.(false);
    }
  };

  const stop = () => {
    running.current?.abort();
    running.current = null;
    onBusyChange?.(false);
    setState("stopped");
  };

  return { state, reason, start, stop, reset: () => setState("idle") };
};

// 保存前の顔の見た目。object URL は差し替える時と画面を離れる時に捨てる。
const usePreview = () => {
  const [preview, setPreview] = useState<string | null>(null);
  const revocableUrl = useRef<string | null>(null);
  useEffect(
    () => () => {
      if (revocableUrl.current) URL.revokeObjectURL(revocableUrl.current);
    },
    [],
  );
  const show = (url: string | null, revocable: boolean) => {
    if (revocableUrl.current) URL.revokeObjectURL(revocableUrl.current);
    revocableUrl.current = revocable ? url : null;
    setPreview(url);
  };
  return { preview, show };
};

// 板 CharacterEdit の顔の行と「顔を変える」。
export const CharacterAvatarPicker = ({
  characterId,
  name,
  tagline,
  look,
  savedAvatarRef,
  avatarRef,
  onChange,
  onSendingChange,
  onNeedLook,
}: {
  characterId?: string;
  name: string;
  tagline: string;
  look: AvatarLook;
  // 保存済みの値。これと同じ間は通常の配信 URL で、違う間は選択直後の見た目か保存前の配信 URL で出す。
  savedAvatarRef: string | null;
  avatarRef: string | null;
  onChange: (ref: string | null) => void;
  onSendingChange?: (sending: boolean) => void;
  onNeedLook: () => void;
}) => {
  const [panel, setPanel] = useState<Panel>(null);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<SendError | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const { preview, show } = usePreview();
  const draw = useAvatarDraw(
    characterId,
    (ref) => {
      show(null, false);
      onChange(ref);
    },
    onSendingChange,
  );
  const current = currentAvatarSrc({ characterId, savedAvatarRef, avatarRef, preview });

  const updateSending = (value: boolean) => {
    setSending(value);
    onSendingChange?.(value);
  };

  const send = async (task: () => Promise<string>, shown: () => string, revocable: boolean) => {
    const url = shown();
    setPanel(null);
    draw.reset();
    setError(null);
    updateSending(true);
    try {
      onChange(await task());
      show(url, revocable);
    } catch (cause) {
      if (revocable) URL.revokeObjectURL(url);
      setError({
        message: sendFailure(cause),
        retry: () => void send(task, shown, revocable),
      });
    } finally {
      updateSending(false);
    }
  };

  const onFile = (file: File | undefined) => {
    if (!file) return;
    const reason = checkAvatarFile(file);
    if (reason) {
      setPanel(null);
      setError({ message: reason, retry: null });
      return;
    }
    void send(
      () => uploadAvatarFile(characterId, file),
      () => URL.createObjectURL(file),
      true,
    );
  };

  const startDraw = () => {
    setPanel(null);
    setError(null);
    void draw.start(look);
  };

  const busy = sending || draw.state === "drawing" || draw.state === "slow";
  return (
    <section className="v2-avatar-picker" aria-label="顔">
      <div className="v2-edit-face">
        {current ? (
          <img className="v2-avatar-picker-face" src={current} alt="いまの顔" />
        ) : (
          <span className="v2-avatar-picker-face" aria-hidden="true" />
        )}
        <span className="v2-edit-face-text">
          <span className="v2-edit-face-name">{name}</span>
          <span className="v2-edit-face-tagline">{tagline}</span>
        </span>
        <button
          type="button"
          className="v2-edit-surface"
          aria-expanded={panel === "menu"}
          disabled={busy}
          onClick={() => setPanel("menu")}
        >
          顔を変える
        </button>
      </div>
      <input
        ref={fileInput}
        type="file"
        accept="image/png,image/jpeg,image/webp,image/gif"
        aria-label="顔にする画像のファイル"
        hidden
        onChange={(event) => {
          onFile(event.target.files?.[0]);
          event.target.value = "";
        }}
      />
      {panel === "menu" && (
        <AvatarMenu
          canAlbum={Boolean(characterId)}
          hasAvatar={Boolean(avatarRef)}
          onClose={() => setPanel(null)}
          onUpload={() => fileInput.current?.click()}
          onDraw={startDraw}
          onAlbum={() => setPanel("album")}
          onClear={() => {
            onChange(null);
            show(null, false);
            setPanel(null);
          }}
        />
      )}
      {panel === "album" && characterId && (
        <AvatarAlbumSheet
          characterId={characterId}
          name={name}
          sending={sending}
          onClose={() => setPanel(null)}
          onDraw={startDraw}
          onChoose={(item) =>
            void send(
              () => chooseAvatarImage(characterId, item.messageId),
              () => item.imageUrl,
              false,
            )
          }
        />
      )}
      <SendStatus sending={sending} error={error} />
      <DrawStatus
        state={draw.state}
        reason={draw.reason}
        onStop={draw.stop}
        onDraw={startDraw}
        onNeedLook={() => {
          draw.reset();
          onNeedLook();
        }}
      />
    </section>
  );
};
