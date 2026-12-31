// 声の画面の動き（RIT-210、板 Voice）。読み込み・選ぶ・試し聞き・保存・元に戻すを持つ。
// 選んだ値（choice）と最後に保存した値（saved）を分けて持ち、保存するまで saved を変えない。
import { useCallback, useEffect, useRef, useState } from "react";

import { messageLayers } from "../lib/message-layers";
import {
  choiceOf,
  deleteVoice,
  getVoice,
  previewVoice,
  putVoice,
  sameChoice,
  VoiceRequestError,
  type StoredVoice,
  type VoiceChoice,
} from "../lib/voice";

// 時間の値（RIT-210 もと未決 3）。試し聞きは 5 秒で「少し時間がかかっています」、保存の知らせは 5 秒。
export const PREVIEW_SLOW_MS = 5_000;
export const SAVED_TOAST_MS = 5_000;

const FALLBACK_SAMPLE = "こんにちは。この声で話します。";
const SAMPLE_MAX = 120;

const plain = (text: string) => text.replace(/<[^>]*>/g, "").trim();

// 試し聞きの見本の文: そのキャラの最初のひとことの台詞（RIT-210 もと未決 5）。台詞が取れない時だけ
// 決まった文に倒す（黙って鳴らさない事はしない）。
export const sampleTextOf = (greeting: string | null | undefined): string => {
  const layer = messageLayers(greeting ?? "", false).find(
    (entry) => entry.kind === "dialogue" && plain(entry.text),
  );
  return layer ? plain(layer.text).slice(0, SAMPLE_MAX) : FALLBACK_SAMPLE;
};

// 試し聞きの段。failed は「声を出せませんでした」、offline は試し聞きを押した時に通信が無かった。
export type PreviewState = "idle" | "waiting" | "slow" | "playing" | "failed" | "offline";
// 保存の段。offline は「オフラインです」。
export type SaveState = "idle" | "saving" | "failed" | "offline";

// 無音の短い WAV。押した処理の中で同期に鳴らし、iPhone の Safari が合成を待った後の再生を
// 拒まないよう、再生の許しを先に取る。
const SILENT_WAV =
  "data:audio/wav;base64,UklGRigAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YQQAAACAgICA";

// 試し聞きの鳴らし手。画面が持つ 1 つの audio 要素を使い回し、作った声の URL を片付ける。
const createPreviewPlayer = () => {
  let element: HTMLAudioElement | null = null;
  let url: string | null = null;
  const release = () => {
    element?.pause();
    if (url !== null) URL.revokeObjectURL(url);
    url = null;
  };
  return {
    unlock: () => {
      release();
      element ??= new Audio();
      element.src = SILENT_WAV;
      void element.play().catch(() => {});
    },
    play: async (blob: Blob, onEnded: () => void) => {
      if (element === null) element = new Audio();
      release();
      url = URL.createObjectURL(blob);
      element.src = url;
      element.onended = onEnded;
      await element.play();
    },
    stop: release,
  };
};

export const useVoiceEditor = (characterId: string, greeting: string | null | undefined) => {
  const [load, setLoad] = useState<"loading" | "error" | "ready">("loading");
  const [saved, setSaved] = useState<StoredVoice | null>(null);
  const [choice, setChoice] = useState<VoiceChoice | null>(null);
  // 声を決めていない間、本人が声の種類を押したか。押すまではどの声にも印を付けない。
  const [typePicked, setTypePicked] = useState(false);
  const [preview, setPreview] = useState<PreviewState>("idle");
  const [save, setSave] = useState<SaveState>("idle");
  const [undo, setUndo] = useState<StoredVoice | null>(null);
  const [loadKey, setLoadKey] = useState(0);
  const [player] = useState(createPreviewPlayer);
  // 試し聞きの 1 回ごとの打ち切りと時計。押し直し・止める・閉じるで前の回を止める。
  const round = useRef<{
    abort: AbortController | null;
    slow: ReturnType<typeof setTimeout> | null;
  }>({ abort: null, slow: null });

  useEffect(() => {
    let alive = true;
    getVoice(characterId).then(
      (stored) => {
        if (!alive) return;
        setSaved(stored);
        setChoice(choiceOf(stored));
        setTypePicked(false);
        setLoad("ready");
      },
      () => {
        if (alive) setLoad("error");
      },
    );
    return () => {
      alive = false;
    };
  }, [characterId, loadKey]);

  // 保存の知らせは 5 秒で消え、消えたら「元に戻す」の値も捨てる。
  useEffect(() => {
    if (undo === null) return;
    const timer = setTimeout(() => setUndo(null), SAVED_TOAST_MS);
    return () => clearTimeout(timer);
  }, [undo]);

  // 失敗した「元に戻す」の戻し先。「もう一度」はそれをやり直す（選んでいる値＝戻す前の値を
  // 保存し直して、戻したつもりの声が残らんため）。保存の失敗の「もう一度」は今の値を保存する。
  const failedUndo = useRef<{ next: VoiceChoice | null } | null>(null);

  const endRound = useCallback(() => {
    if (round.current.slow !== null) clearTimeout(round.current.slow);
    round.current.slow = null;
    round.current.abort?.abort();
    round.current.abort = null;
    player.stop();
  }, [player]);

  useEffect(() => endRound, [endRound]);

  const stopPreview = useCallback(() => {
    endRound();
    setPreview("idle");
  }, [endRound]);

  const startPreview = () => {
    if (choice === null) return;
    endRound();
    // 押した処理の中で同期に鳴らして、再生の許しを取る。
    player.unlock();
    const abort = new AbortController();
    round.current.abort = abort;
    // 保存の失敗の札は消す（試し聞きの札と重ねない）。ただ「元に戻す」の失敗は、やり直す先を
    // 失うと戻したつもりの声が残るので消さない。
    if (failedUndo.current === null) setSave((state) => (state === "saving" ? state : "idle"));
    setPreview("waiting");
    round.current.slow = setTimeout(() => {
      setPreview((state) => (state === "waiting" ? "slow" : state));
    }, PREVIEW_SLOW_MS);
    previewVoice(characterId, sampleTextOf(greeting), choice, abort.signal)
      .then(async (blob) => {
        if (abort.signal.aborted) return;
        if (round.current.slow !== null) clearTimeout(round.current.slow);
        await player.play(blob, () => {
          if (round.current.abort === abort) stopPreview();
        });
        if (!abort.signal.aborted) setPreview("playing");
      })
      .catch((error: unknown) => {
        if (abort.signal.aborted) return;
        endRound();
        const offline = error instanceof VoiceRequestError && error.offline;
        setPreview(offline ? "offline" : "failed");
      });
  };

  // 保存か、行ごと消す（元に戻す先が「決めていない」の時）。before が在れば、成功で元に戻すを出す。
  const commit = async (next: VoiceChoice | null, before: StoredVoice | null) => {
    setSave("saving");
    setUndo(null);
    try {
      const stored =
        next === null ? await deleteVoice(characterId) : await putVoice(characterId, next);
      failedUndo.current = null;
      setSaved(stored);
      setChoice(choiceOf(stored));
      setTypePicked(false);
      setSave("idle");
      if (before !== null) setUndo(before);
    } catch (error) {
      failedUndo.current = before === null ? { next } : null;
      setSave(error instanceof VoiceRequestError && error.offline ? "offline" : "failed");
    }
  };

  const saveChoice = async () => {
    if (choice === null || saved === null) return;
    stopPreview();
    const retryUndo = failedUndo.current;
    if (retryUndo !== null && save !== "idle") {
      await commit(retryUndo.next, null);
      return;
    }
    await commit(choice, saved);
  };

  const undoSave = async () => {
    const before = undo;
    if (before === null) return;
    stopPreview();
    await commit(before.isDecided ? choiceOf(before) : null, null);
  };

  return {
    load,
    saved,
    choice,
    setChoice,
    // 画面で印を付ける声。choice は決めていない時も既定の声を持つ（試し聞きと保存に使う）。
    markedType: saved?.isDecided || typePicked ? (choice?.voiceType ?? null) : null,
    pickType: (voiceType: VoiceChoice["voiceType"]) => {
      setTypePicked(true);
      setChoice((current) => current && { ...current, voiceType });
    },
    preview,
    save,
    undo,
    // 決めていない間は、はじめの声と同じ声を押しただけでも、保存していない選択になる。
    dirty:
      choice !== null &&
      saved !== null &&
      (!sameChoice(choice, choiceOf(saved)) || (typePicked && !saved.isDecided)),
    reload: () => {
      setLoad("loading");
      setLoadKey((key) => key + 1);
    },
    startPreview,
    stopPreview,
    saveChoice,
    undoSave,
  };
};

export type VoiceEditor = ReturnType<typeof useVoiceEditor>;
