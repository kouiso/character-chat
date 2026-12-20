// 音声通話の聞き取り口（RIT-213、#462 段階 3）。ウェブは Web Speech API、アプリは
// ネイティブの聞き取り部品を使う。アプリの WebView には Web Speech API の聞き取りが無いため。
// 通話の流れ（use-voice-call）はどちらでも「一言聞いて文字で返す」だけを頼る。
import type { SpeechRecognitionPlugin } from "@capacitor-community/speech-recognition";
import { registerPlugin } from "@capacitor/core";

import { nativePluginAvailable } from "./native-platform";

export type SpeechInputFailure = "permission" | "microphone" | "unsupported" | "interrupted";

const FAILURE_MESSAGES: Record<SpeechInputFailure, string> = {
  permission: "マイクか音声認識の許可がありません。端末の設定で許可してください",
  microphone: "マイクが見つかりません",
  // iOS は通信が切れている間も「使えない」と答えるので、端末のせいと決めつけない。
  unsupported: "今は声の聞き取りを使えません。通信と端末の設定を確かめてください",
  interrupted:
    "声の聞き取りが続けて止まりました。マイクを他のアプリが使っていないか、通信を確かめてください",
};

// 待っても直らない失敗。通話の流れはこれを受けたら聞き直さずに止め、理由を見せる。
export class SpeechInputError extends Error {
  readonly reason: SpeechInputFailure;
  constructor(reason: SpeechInputFailure) {
    super(FAILURE_MESSAGES[reason]);
    this.name = "SpeechInputError";
    this.reason = reason;
  }
}

export interface SpeechInput {
  // 一言を聞き取って文字で返す。聞き取れずに区切った時は空文字を返す。
  // 一時的な失敗は Error、直らない失敗は SpeechInputError で落ちる。
  // onListening はマイクが実際に聞き始めた時に呼ぶ（通話の画面が「つないでいます」を外す合図）。
  listen: (onListening?: () => void) => Promise<string>;
  // 今の一言だけを止める（消音・考えている間）。進行中の listen は解決しないまま捨てられ、
  // 入れ物は次の listen でまた使える。
  cancel: () => void;
  // 聞き取りをやめる（通話を終えた時）。進行中の listen は解決しないまま捨てられる。
  abort: () => void;
}

// --- ウェブ（Web Speech API） ---

// Web Speech API は型定義が無い環境があるため必要分だけ宣言する。
interface SpeechRecognitionLike {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: ((event: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onstart: (() => void) | null;
  onend: (() => void) | null;
  onerror: ((event: { error?: string }) => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
}

type SpeechRecognitionCtor = new () => SpeechRecognitionLike;

const isRecognitionCtor = (value: unknown): value is SpeechRecognitionCtor =>
  typeof value === "function";

const recognitionCtor = (): SpeechRecognitionCtor | null => {
  if (typeof window === "undefined") return null;
  // ブラウザにより接頭辞つきの名前だけがある。DOM の型定義に無いので名前で引く。
  const ctor: unknown =
    Reflect.get(window, "SpeechRecognition") ?? Reflect.get(window, "webkitSpeechRecognition");
  return isRecognitionCtor(ctor) ? ctor : null;
};

// 黙っていた時の知らせ。失敗ではないので、同じ認識を張り直して聞き続ける。
// こちらから止めた時（aborted）は回を閉じた後なので届かない。それ以外の aborted は他に
// マイクを取られた等なので、間を置いて聞き直す側（一時的な失敗）へ回す。
const WEB_QUIET_ERRORS = new Set(["no-speech"]);

const webFailure = (code: string | undefined): Error => {
  if (code === "not-allowed" || code === "service-not-allowed") {
    return new SpeechInputError("permission");
  }
  if (code === "audio-capture") return new SpeechInputError("microphone");
  return new Error(`speech recognition error: ${code ?? "unknown"}`);
};

const createWebSpeechInput = (Ctor: SpeechRecognitionCtor): SpeechInput => {
  let aborted = false;
  let cancelCurrent: (() => void) | null = null;
  const cancel = () => {
    cancelCurrent?.();
    cancelCurrent = null;
  };
  return {
    listen: (onListening) => {
      if (aborted) return new Promise<string>(() => {});
      cancel();
      return new Promise<string>((resolve, reject) => {
        const rec = new Ctor();
        let settled = false;
        cancelCurrent = () => {
          settled = true;
          rec.abort();
        };
        rec.lang = "ja-JP";
        rec.continuous = false;
        rec.interimResults = false;
        rec.onstart = () => {
          if (!settled) onListening?.();
        };
        rec.onresult = (event) => {
          const transcript = Array.from(
            { length: event.results.length },
            (_, i) => event.results[i]?.[0]?.transcript ?? "",
          )
            .join("")
            .trim();
          if (!transcript || settled) return;
          settled = true;
          resolve(transcript);
        };
        rec.onend = () => {
          // 無音で途切れる端末があるので、結果が出るまで同じ認識を張り直す。
          if (settled) return;
          try {
            rec.start();
          } catch {
            // start 済みの例外は次の onend に任せる。
          }
        };
        rec.onerror = (event) => {
          if (settled || WEB_QUIET_ERRORS.has(event.error ?? "")) return;
          settled = true;
          reject(webFailure(event.error));
        };
        try {
          rec.start();
        } catch (error) {
          settled = true;
          reject(error instanceof Error ? error : new Error("speech recognition start failed"));
        }
      });
    },
    cancel,
    abort: () => {
      aborted = true;
      cancel();
    },
  };
};

// --- アプリ（ネイティブの聞き取り部品） ---

// 部品の型をそのまま使うと試験の偽物が作れないので、使う所だけを狭い形に写す。
export interface NativeRecognizer {
  available: () => Promise<boolean>;
  ensurePermission: () => Promise<boolean>;
  start: () => Promise<void>;
  stop: () => Promise<void>;
  isListening: () => Promise<boolean>;
  onPartial: (listener: (text: string) => void) => Promise<() => void>;
  onStopped: (listener: () => void) => Promise<() => void>;
}

const fromPlugin = (plugin: SpeechRecognitionPlugin): NativeRecognizer => ({
  available: async () => (await plugin.available()).available,
  ensurePermission: async () => {
    let state = (await plugin.checkPermissions()).speechRecognition;
    if (state === "prompt" || state === "prompt-with-rationale") {
      state = (await plugin.requestPermissions()).speechRecognition;
    }
    return state === "granted";
  },
  start: async () => {
    // 部品の区切り方は端末で違う（Android は自分で区切り、iOS は止めるまで聞き続ける）。
    // 途中の結果を受けて、区切りはこちらの時計でそろえる。
    await plugin.start({ language: "ja-JP", maxResults: 1, partialResults: true, popup: false });
  },
  stop: () => plugin.stop(),
  isListening: async () => (await plugin.isListening()).listening,
  onPartial: async (listener) => {
    const handle = await plugin.addListener("partialResults", (data) => {
      listener(data.matches[0] ?? "");
    });
    return () => void handle.remove();
  },
  onStopped: async (listener) => {
    const handle = await plugin.addListener("listeningState", (data) => {
      if (data.status === "stopped") listener();
    });
    return () => void handle.remove();
  },
});

// 話し終わりとみなす無音の長さ。途中の結果が変わらなくなってからの時間で測る。
export const NATIVE_SILENCE_MS = 1200;
// 止めた・区切った後、確定の結果が届くのを待つ長さ。どちらの端末も確定は止まった知らせの後に届く。
export const NATIVE_FINAL_GRACE_MS = 1200;
// 何も聞こえない時に一度区切る長さ。区切った後は通話の流れが聞き直す。
export const NATIVE_NO_SPEECH_MS = 10_000;
// 聞き取りが続いているかを確かめる間隔。部品は聞き始めた後の失敗（話し出す前の時間切れ、
// マイク使用中、通信切れ）を知らせずに止まるので、止まっていたら区切る。
export const NATIVE_POLL_MS = 1000;
// 話し続けても区切る長さ。iOS の聞き取りは 1 分で打ち切られるため、その前に区切る。
export const NATIVE_MAX_LISTEN_MS = 50_000;
// 何も聞き取れないまま、この長さより早く止まった回は「失敗で止まった」とみなす。
// Android の話し出す前の時間切れ（約 5 秒）より短く、すぐ落ちる失敗より長い。
export const NATIVE_QUICK_STOP_MS = 3000;
// 失敗で止まった回がこの数だけ続いたら、聞き直し続けずに通話を止めて理由を出す。
export const NATIVE_QUICK_STOP_LIMIT = 3;

const nativeStartFailure = (error: unknown): Error => {
  const message = error instanceof Error ? error.message : String(error);
  // iOS は許可が無いと "Missing permission"・"User denied access to microphone" で断る。
  if (/permission|denied/i.test(message)) return new SpeechInputError("permission");
  return error instanceof Error ? error : new Error(message);
};

// 通話 1 本につき 1 つ作り、通話の間は使い回す。部品は端末に 1 つしか無く、知らせも共通なので、
// 入れ物を作り直すと古い回の時計が新しい回を止める。切った（abort）入れ物は二度と聞かない。
export const createNativeSpeechInput = (recognizer: NativeRecognizer): SpeechInput => {
  let ready = false;
  let aborted = false;
  let quickStops = 0;
  let cancelCurrent: (() => void) | null = null;

  const prepare = async () => {
    if (ready) return;
    if (!(await recognizer.available())) throw new SpeechInputError("unsupported");
    if (!(await recognizer.ensurePermission())) throw new SpeechInputError("permission");
    ready = true;
  };

  // 切られた後の listen は解決しないまま捨てる（呼び手はもう結果を見ない）。
  const never = () => new Promise<string>(() => {});

  // 直前の回の start。次の回はこれが済むのを待ってから始める。
  let lastStart: Promise<unknown> = Promise.resolve();

  // 止めた回数。許可を待つ間に止められた回が、後から聞き始めんように使う。
  let cancels = 0;
  const cancel = () => {
    cancels += 1;
    cancelCurrent?.();
  };

  const listen = async (onListening?: () => void): Promise<string> => {
    if (aborted) return never();
    cancel();
    const generation = cancels;
    await prepare();
    if (aborted || generation !== cancels) return never();
    return new Promise<string>((resolve, reject) => {
      const startedAt = Date.now();
      let latest = "";
      let heard = false;
      let ended = false;
      // 前の回を止めた知らせが遅れて届くことがあるので、聞き始めるまでは止まった知らせを受けない。
      let started = false;
      let stopRequested = false;
      let settled = false;
      let silenceTimer: ReturnType<typeof setTimeout> | null = null;
      const timers = new Set<ReturnType<typeof setTimeout>>();
      const removers: Array<() => void> = [];

      const later = (ms: number, run: () => void) => {
        const timer = setTimeout(() => {
          timers.delete(timer);
          run();
        }, ms);
        timers.add(timer);
        return timer;
      };
      const cleanup = () => {
        for (const timer of timers) clearTimeout(timer);
        timers.clear();
        for (const remove of removers) remove();
        removers.length = 0;
        // 後から始まった回の取消を消さない（消すと消音・終了でその回のマイクを止められない）。
        if (cancelCurrent === cancelThis) cancelCurrent = null;
      };
      const fail = (error: Error) => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(error);
      };
      const finish = () => {
        if (settled) return;
        const text = latest.trim();
        // 何も聞かずにすぐ止まった回が続くのは、部品が聞き始めた後に失敗している印。
        // 黙って聞き直し続けると、押した人には理由が分からんまま開始音だけが鳴り続ける。
        const quick = !heard && !stopRequested && Date.now() - startedAt < NATIVE_QUICK_STOP_MS;
        quickStops = quick ? quickStops + 1 : 0;
        if (quickStops >= NATIVE_QUICK_STOP_LIMIT) {
          quickStops = 0;
          fail(new SpeechInputError("interrupted"));
          return;
        }
        settled = true;
        cleanup();
        resolve(text);
      };
      const waitForFinal = () => {
        // 止まった知らせの後に確定が届くので、次の結果か時間切れの早い方で返す。
        later(NATIVE_FINAL_GRACE_MS, finish);
      };
      const requestStop = () => {
        if (stopRequested || settled) return;
        stopRequested = true;
        void recognizer.stop().catch(() => {});
        waitForFinal();
      };

      const cancelThis = () => {
        settled = true;
        cleanup();
        void recognizer.stop().catch(() => {});
      };
      cancelCurrent = cancelThis;

      const onPartial = (text: string) => {
        if (settled) return;
        latest = text;
        if (text.trim()) heard = true;
        // 止めた後・区切った後に届いた結果は確定なので、そこで返す。
        if (ended || stopRequested) {
          finish();
          return;
        }
        if (silenceTimer !== null) {
          clearTimeout(silenceTimer);
          timers.delete(silenceTimer);
        }
        silenceTimer = later(NATIVE_SILENCE_MS, requestStop);
      };
      const onStopped = () => {
        if (settled || ended || !started) return;
        ended = true;
        if (!stopRequested) waitForFinal();
      };

      void (async () => {
        try {
          removers.push(await recognizer.onPartial(onPartial));
          removers.push(await recognizer.onStopped(onStopped));
          if (settled) {
            cleanup();
            return;
          }
          later(NATIVE_NO_SPEECH_MS, () => {
            if (!heard) requestStop();
          });
          later(NATIVE_MAX_LISTEN_MS, requestStop);
          // 部品は端末に 1 つなので、前の回の start（とその後の止め）が済んでから始める。
          // 重なると、取り消した前の回の止めがこの回を止めてしまう。
          const starting = lastStart.then(async () => {
            if (settled) return false;
            await recognizer.start();
            // start を待つ間に切られた時、部品は聞き始めた所なので、次の回が始まる前に止める。
            if (settled) {
              await recognizer.stop().catch(() => {});
              return false;
            }
            return true;
          });
          lastStart = starting.catch(() => {});
          if (!(await starting)) return;
          started = true;
          onListening?.();
          const poll = () => {
            later(NATIVE_POLL_MS, () => {
              void recognizer.isListening().then(
                (listening) => {
                  if (settled || ended) return;
                  if (listening) poll();
                  else onStopped();
                },
                () => {
                  if (!settled && !ended) poll();
                },
              );
            });
          };
          poll();
        } catch (error) {
          fail(nativeStartFailure(error));
        }
      })();
    });
  };

  return {
    listen,
    cancel,
    abort: () => {
      aborted = true;
      cancel();
    },
  };
};

// --- 選び方 ---

const NATIVE_PLUGIN = "SpeechRecognition";
// 部品の入口は読み込んだだけで window に触る物があり、Workers の SSR で落ちる。
// 呼び口だけを作り、部品の JavaScript は読み込まない（アプリの中では呼び口が本体へつながる）。
const nativeRecognition = registerPlugin<SpeechRecognitionPlugin>(NATIVE_PLUGIN);

export const speechInputSupported = (): boolean =>
  nativePluginAvailable(NATIVE_PLUGIN) || recognitionCtor() !== null;

export const createSpeechInput = (): SpeechInput | null => {
  if (nativePluginAvailable(NATIVE_PLUGIN)) {
    return createNativeSpeechInput(fromPlugin(nativeRecognition));
  }
  const Ctor = recognitionCtor();
  return Ctor ? createWebSpeechInput(Ctor) : null;
};
