// 返事をキャラの声で順に鳴らす部品（鳴らし手、RIT-211）。端末で 1 つだけ動く。
// 合成は /api/tts（RIT-210）だけを使い、端末の読み上げへ黙って切り替えない（RIT-130 の方針）。
// iPhone の Safari は音の要素ごとに再生の許しを持つので、要素は 1 つだけ作り、src を差し替えて鳴らす。
import type { Tone } from "@v2/judge";

export type VoiceSegment = {
  // 〈会話 ID〉:〈ターン〉:〈返事の版〉:〈塊の番号〉:〈一節の番号〉。頭 3 つが返事を指す。
  key: string;
  characterId: string;
  text: string;
  tone?: Tone;
};

// autoplay は同じ一節を 2 度鳴らさない（再接続・読み直しで二重に鳴らん）。manual は押せば鳴る。
export type VoiceSource = "autoplay" | "manual";

export type VoicePlayerState =
  | { status: "idle" }
  | { status: "preparing"; key: string; replyKey: string; characterId: string }
  | { status: "playing"; key: string; replyKey: string; characterId: string }
  | {
      status: "failed";
      failedKey: string;
      failedReplyKey: string;
      // その返事の一節が 1 つでも鳴り始めた後の失敗か（札の文を分ける）。
      failedAfterStart: boolean;
    };

export type VoicePlayer = {
  getState: () => VoicePlayerState;
  subscribe: (listener: () => void) => () => void;
  enqueue: (segments: VoiceSegment[], options: { source: VoiceSource }) => void;
  stop: () => void;
  retry: () => void;
  unlock: () => void;
  // 会話を開き直した時に、自動再生で鳴らした印を捨てる。
  resetPlayed: () => void;
};

// 試験の偽物も同じ形で作れるよう、使う分だけの形にする（HTMLAudioElement はこれを満たす）。
export type AudioLike = Pick<HTMLAudioElement, "play" | "pause"> & {
  src: string;
  onended: ((ev: Event) => unknown) | null;
  onerror: ((ev: Event | string) => unknown) | null;
};

export type VoicePlayerDeps = {
  fetch: typeof fetch;
  createAudio: () => AudioLike;
  createObjectURL: (blob: Blob) => string;
  revokeObjectURL: (url: string) => void;
};

// 1 節の合成の打ち切り。RIT-210 の /api/tts と同じ 15 秒。
export const SYNTH_TIMEOUT_MS = 15_000;

// 0.1 秒の無音（16bit・8kHz・モノラル）。押した操作の中で 1 度鳴らし、この要素に許しを取る。
const SILENT_WAV = (() => {
  const samples = 800;
  const bytes = new Uint8Array(44 + samples * 2);
  const view = new DataView(bytes.buffer);
  const ascii = (offset: number, text: string) =>
    [...text].forEach((char, index) => view.setUint8(offset + index, char.charCodeAt(0)));
  ascii(0, "RIFF");
  view.setUint32(4, 36 + samples * 2, true);
  ascii(8, "WAVE");
  ascii(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, 8000, true);
  view.setUint32(28, 16000, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  ascii(36, "data");
  view.setUint32(40, samples * 2, true);
  return `data:audio/wav;base64,${btoa(String.fromCharCode(...bytes))}`;
})();

export const replyKeyOf = (segmentKey: string): string =>
  segmentKey.split(":").slice(0, 3).join(":");

type Synthesis = { blob: Promise<Blob>; controller: AbortController };

const synthesize = (deps: VoicePlayerDeps, segment: VoiceSegment): Synthesis => {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), SYNTH_TIMEOUT_MS);
  const blob = deps
    .fetch("/api/tts", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        characterId: segment.characterId,
        text: segment.text,
        ...(segment.tone ? { tone: segment.tone } : {}),
      }),
      signal: controller.signal,
    })
    .then((res) => {
      if (!res.ok) throw new Error(`tts ${res.status}`);
      return res.blob();
    })
    .finally(() => clearTimeout(timer));
  // 先読みした一節が使われずに捨てられても、未処理の失敗として残さない。
  blob.catch(() => {});
  return { blob, controller };
};

export const createVoicePlayer = (deps: VoicePlayerDeps): VoicePlayer => {
  let state: VoicePlayerState = { status: "idle" };
  const listeners = new Set<() => void>();
  let queue: VoiceSegment[] = [];
  const syntheses = new Map<string, Synthesis>();
  const playedKeys = new Set<string>();
  const startedReplies = new Set<string>();
  // 止める・やり直すたびに進める。古い合成や再生の知らせを捨てるため。
  let generation = 0;
  let audio: AudioLike | null = null;
  // いま要素に入れている一節の音声。無音の許し取りの間は null（その終わりは知らせない）。
  let active: { key: string; url: string } | null = null;
  let unlocked = false;

  const set = (next: VoicePlayerState) => {
    state = next;
    for (const listener of listeners) listener();
  };

  const release = () => {
    if (active === null) return;
    deps.revokeObjectURL(active.url);
    active = null;
  };

  const abortSyntheses = () => {
    for (const synthesis of syntheses.values()) synthesis.controller.abort();
    syntheses.clear();
  };

  const fail = (segment: VoiceSegment) => {
    generation += 1;
    abortSyntheses();
    audio?.pause();
    release();
    const failedReplyKey = replyKeyOf(segment.key);
    set({
      status: "failed",
      failedKey: segment.key,
      failedReplyKey,
      failedAfterStart: startedReplies.has(failedReplyKey),
    });
  };

  const element = (): AudioLike => {
    if (audio !== null) return audio;
    const created = deps.createAudio();
    created.onended = () => finishActive();
    created.onerror = () => {
      const head = queue[0];
      if (active !== null && head?.key === active.key) fail(head);
    };
    audio = created;
    return created;
  };

  const synthesisOf = (segment: VoiceSegment): Synthesis => {
    const existing = syntheses.get(segment.key);
    if (existing) return existing;
    const created = synthesize(deps, segment);
    syntheses.set(segment.key, created);
    return created;
  };

  // 合成し終えた一節を要素へ入れて鳴らす。止める・やり直すで世代が進んでいたら何もしない。
  const playBlob = async (head: VoiceSegment, blob: Blob, runGeneration: number) => {
    const player = element();
    release();
    const url = deps.createObjectURL(blob);
    active = { key: head.key, url };
    player.src = url;
    try {
      await player.play();
    } catch {
      // 自動再生の制限（NotAllowedError）も声を出せなかった事として札に出す。
      if (runGeneration === generation) fail(head);
      return;
    }
    if (runGeneration !== generation) return;
    const replyKey = replyKeyOf(head.key);
    startedReplies.add(replyKey);
    // ごく短い一節は play の解決より先に鳴り終え、次の一節へ進んでいる事がある。
    if (active?.key !== head.key) return;
    set({ status: "playing", key: head.key, replyKey, characterId: head.characterId });
  };

  const pump = async () => {
    const head = queue[0];
    if (head === undefined) {
      set({ status: "idle" });
      return;
    }
    const runGeneration = generation;
    const current = synthesisOf(head);
    // 鳴っている間に次の 1 節を先に作る（先読み 1）。
    const next = queue[1];
    if (next !== undefined) synthesisOf(next);
    set({
      status: "preparing",
      key: head.key,
      replyKey: replyKeyOf(head.key),
      characterId: head.characterId,
    });
    let blob: Blob;
    try {
      blob = await current.blob;
    } catch {
      if (runGeneration === generation) fail(head);
      return;
    }
    if (runGeneration === generation) await playBlob(head, blob, runGeneration);
  };

  // 鳴り終えた知らせは、いま要素に入れている一節の物だけを受ける（無音の許し取りの終わりは捨てる）。
  const finishActive = () => {
    const head = queue[0];
    if (active === null || head?.key !== active.key) return;
    release();
    syntheses.delete(head.key);
    queue = queue.slice(1);
    void pump();
  };

  const stop = () => {
    generation += 1;
    abortSyntheses();
    queue = [];
    startedReplies.clear();
    // 一節を鳴らしていない時は止めない。押した操作の中で取った無音の許し取りを途中で切らないため。
    if (active !== null) audio?.pause();
    release();
    if (state.status !== "idle") set({ status: "idle" });
  };

  const busy = () => state.status === "preparing" || state.status === "playing";

  return {
    getState: () => state,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    enqueue: (segments, { source }) => {
      if (source === "manual") stop();
      const fresh =
        source === "autoplay"
          ? segments.filter((segment) => !playedKeys.has(segment.key))
          : segments;
      if (source === "autoplay") for (const segment of fresh) playedKeys.add(segment.key);
      if (fresh.length === 0) return;
      queue = [...queue, ...fresh];
      // 失敗の札が出ている間は足すだけ。「もう一度」で失敗した一節から続ける。
      if (busy() || state.status === "failed") {
        const next = queue[1];
        if (state.status !== "failed" && next !== undefined) synthesisOf(next);
        return;
      }
      void pump();
    },
    stop,
    retry: () => {
      if (state.status !== "failed") return;
      generation += 1;
      void pump();
    },
    unlock: () => {
      // 鳴っている要素を無音で差し替えない。止めた後か、まだ鳴らしていない時だけ。
      if (unlocked || busy()) return;
      const player = element();
      release();
      player.src = SILENT_WAV;
      // play は押した操作の中で同期に呼ぶ。古い端末は Promise を返さず、投げる事もある。
      try {
        void Promise.resolve(player.play()).then(
          () => {
            unlocked = true;
          },
          () => {},
        );
      } catch {
        // 許しを取れなくても、鳴らす時に拒まれて札に出る。
      }
    },
    resetPlayed: () => playedKeys.clear(),
  };
};

const IDLE: VoicePlayerState = { status: "idle" };

// 画面の外（SSR）では要素を作らない。最初に使った時に作る。
let shared: VoicePlayer | null = null;
const sharedPlayer = (): VoicePlayer => {
  shared ??= createVoicePlayer({
    fetch: (...args) => fetch(...args),
    createAudio: () => new Audio(),
    createObjectURL: (blob) => URL.createObjectURL(blob),
    revokeObjectURL: (url) => URL.revokeObjectURL(url),
  });
  return shared;
};

export const voicePlayer: VoicePlayer = {
  getState: () => shared?.getState() ?? IDLE,
  subscribe: (listener) => sharedPlayer().subscribe(listener),
  enqueue: (segments, options) => sharedPlayer().enqueue(segments, options),
  stop: () => shared?.stop(),
  retry: () => shared?.retry(),
  unlock: () => sharedPlayer().unlock(),
  resetPlayed: () => shared?.resetPlayed(),
};
