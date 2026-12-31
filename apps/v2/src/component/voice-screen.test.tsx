// 声の画面（RIT-210・板 Voice の 13 状態）。fetch と audio を差し替えて、板の文言と、
// 試し聞きの鳴らし方（押した時に鳴らした同じ要素で鳴らす）・保存・元に戻す・戻る時の確かめを見る。
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { sampleTextOf } from "../hook/use-voice-editor";
import { VoiceScreen } from "./voice-screen";

type Stored = {
  voiceType: string;
  speedStep: number;
  pitchStep: number;
  intonationStep: number;
  isDecided: boolean;
  updatedAt: number | null;
};

const decided: Stored = {
  voiceType: "soft",
  speedStep: 2,
  pitchStep: 3,
  intonationStep: 4,
  isDecided: true,
  updatedAt: 1,
};
const undecided: Stored = {
  voiceType: "calm",
  speedStep: 3,
  pitchStep: 3,
  intonationStep: 3,
  isDecided: false,
  updatedAt: null,
};

class FakeAudio {
  static made: FakeAudio[] = [];
  src = "";
  onended: (() => void) | null = null;
  play = vi.fn(async () => {});
  pause = vi.fn();
  constructor() {
    FakeAudio.made.push(this);
  }
}

type Route = (url: string, init?: RequestInit) => Promise<Response>;
let route: Route;
const calls: Array<{ url: string; init?: RequestInit }> = [];

const json = (body: unknown, status = 200) => Response.json(body, { status });

const renderScreen = (greeting = "「よろしくね」") => {
  const onBack = vi.fn();
  render(
    <VoiceScreen characterId="c1" characterName="霜月 鈴" greeting={greeting} onBack={onBack} />,
  );
  return { onBack };
};

beforeEach(() => {
  FakeAudio.made = [];
  calls.length = 0;
  route = async (url, init) => {
    if (url.includes("/voice") && (init?.method ?? "GET") === "GET") return json(decided);
    return json({ error: "x" }, 500);
  };
  vi.stubGlobal("Audio", FakeAudio);
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url, init });
      return route(url, init);
    }),
  );
  vi.stubGlobal(
    "URL",
    Object.assign(URL, { createObjectURL: () => "blob:voice", revokeObjectURL: vi.fn() }),
  );
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("声の画面", () => {
  it("声を決めてある時: 選んだ種類と段の名前、試し聞きと保存を出す", async () => {
    renderScreen();
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("霜月 鈴 の声");
    expect(screen.getByRole("status", { name: "読み込んでいます" })).toBeTruthy();
    const soft = await screen.findByRole("radio", { name: "やわらかい" });
    expect(soft.getAttribute("aria-checked")).toBe("true");
    expect(screen.getByRole("slider", { name: "話す速さ" }).getAttribute("aria-valuetext")).toBe(
      "ややゆっくり",
    );
    expect(screen.getByRole("slider", { name: "抑揚" }).getAttribute("aria-valuetext")).toBe(
      "ややゆたか",
    );
    expect(screen.getByRole("button", { name: "試し聞き" })).toBeTruthy();
    expect(screen.getByText("試し聞きで確かめてから、保存で決まります。")).toBeTruthy();
    expect(screen.queryByText("まだ決めていません。", { exact: false })).toBeNull();
  });

  it("まだ声を決めていない時: 知らせを出し、どの声にも印を付けない。話し方は全部ふつう", async () => {
    route = async () => json(undecided);
    renderScreen();
    expect(await screen.findByText("まだ決めていません。", { exact: false })).toBeTruthy();
    expect(screen.queryByRole("radio", { checked: true })).toBeNull();
    for (const name of ["話す速さ", "声の高さ", "抑揚"]) {
      expect(screen.getByRole("slider", { name }).getAttribute("aria-valuetext")).toBe("ふつう");
    }
  });

  it("まだ声を決めていない時: 選ばずに試し聞きすると、はじめの声で鳴らし、印は付かない", async () => {
    route = async (url) => (url === "/api/tts" ? new Promise<Response>(() => {}) : json(undecided));
    renderScreen();
    await screen.findByText("まだ決めていません。", { exact: false });
    fireEvent.click(screen.getByRole("button", { name: "試し聞き" }));
    const body = JSON.parse(String(calls.find((c) => c.url === "/api/tts")?.init?.body));
    expect(body.preview.voiceType).toBe("calm");
    expect(screen.queryByRole("radio", { checked: true })).toBeNull();
  });

  it("まだ声を決めていない時: はじめの声と同じ声を選んでも、選んだ印が付く", async () => {
    route = async () => json(undecided);
    renderScreen();
    fireEvent.click(await screen.findByRole("radio", { name: "落ち着いた" }));
    expect(screen.getByRole("radio", { name: "落ち着いた" }).getAttribute("aria-checked")).toBe(
      "true",
    );
  });

  it("まだ声を決めていない時: はじめの声を選んで戻ろうとすると、確かめる", async () => {
    route = async () => json(undecided);
    const { onBack } = renderScreen();
    fireEvent.click(await screen.findByRole("radio", { name: "落ち着いた" }));
    fireEvent.click(screen.getByRole("button", { name: "戻る" }));
    expect(screen.getByRole("alertdialog", { name: "保存せずに閉じますか？" })).toBeTruthy();
    expect(onBack).not.toHaveBeenCalled();
  });

  it("読み込めなかった時: 文ともう一度で読み直す", async () => {
    let fail = true;
    route = async () => (fail ? json({ error: "not_found" }, 404) : json(decided));
    renderScreen();
    expect(await screen.findByText("声の設定を読み込めませんでした。")).toBeTruthy();
    fail = false;
    fireEvent.click(screen.getByRole("button", { name: "もう一度" }));
    expect(await screen.findByRole("radio", { name: "やわらかい" })).toBeTruthy();
  });

  it("試し聞き: 押した時に鳴らした同じ要素で、選んでいる値と見本の文で鳴らす", async () => {
    let resolveTts: (res: Response) => void = () => {};
    route = async (url) =>
      url === "/api/tts"
        ? new Promise<Response>((resolve) => {
            resolveTts = resolve;
          })
        : json(decided);
    renderScreen("<action>手を振る</action><dialogue>おはよう</dialogue>");
    fireEvent.click(await screen.findByRole("radio", { name: "明るい" }));
    fireEvent.click(screen.getByRole("button", { name: "試し聞き" }));
    // 押した処理の中で無音を鳴らす（合成を待つ前に、再生の許しを取る）。
    expect(FakeAudio.made).toHaveLength(1);
    expect(FakeAudio.made[0]?.play).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("status").textContent).toContain("声を用意しています");
    expect(screen.getByRole("button", { name: "止める" })).toBeTruthy();
    const body = JSON.parse(String(calls.find((c) => c.url === "/api/tts")?.init?.body));
    expect(body).toEqual({
      characterId: "c1",
      text: "おはよう",
      preview: { voiceType: "bright", speedStep: 2, pitchStep: 3, intonationStep: 4 },
    });
    await act(async () => {
      resolveTts(new Response(new Blob(["RIFF"])));
    });
    expect(FakeAudio.made).toHaveLength(1);
    expect(FakeAudio.made[0]?.src).toBe("blob:voice");
    expect(screen.getByRole("status").textContent).toContain("いまの設定で読み上げています");
    await act(async () => {
      FakeAudio.made[0]?.onended?.();
    });
    expect(screen.getByRole("button", { name: "試し聞き" })).toBeTruthy();
  });

  it("見本の文は最初のひとことの台詞、台詞が無い時だけ決まった文", () => {
    expect(sampleTextOf("<action>手を振る</action>")).toBe("こんにちは。この声で話します。");
    expect(sampleTextOf("やあ、来たね")).toBe("やあ、来たね");
    expect(sampleTextOf("あ".repeat(200))).toHaveLength(120);
  });

  it("試し聞きに 5 秒かかると知らせを足し、止めると要求を打ち切る", async () => {
    let signal: AbortSignal | null | undefined;
    route = async (url, init) => {
      if (url !== "/api/tts") return json(decided);
      signal = init?.signal;
      return new Promise<Response>(() => {});
    };
    renderScreen();
    await screen.findByRole("radio", { name: "やわらかい" });
    vi.useFakeTimers();
    fireEvent.click(screen.getByRole("button", { name: "試し聞き" }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000);
    });
    expect(screen.getByRole("status").textContent).toContain("少し時間がかかっています");
    fireEvent.click(screen.getByRole("button", { name: "止める" }));
    expect(signal?.aborted).toBe(true);
    expect(screen.getByRole("button", { name: "試し聞き" })).toBeTruthy();
  });

  it("声を出せなかった時: 文と、もう一度で試し聞きをやり直す", async () => {
    route = async (url) =>
      url === "/api/tts" ? json({ error: "tts_not_configured" }, 503) : json(decided);
    renderScreen();
    await screen.findByRole("radio", { name: "やわらかい" });
    fireEvent.click(screen.getByRole("button", { name: "試し聞き" }));
    expect(await screen.findByText("声を出せませんでした。")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "もう一度" }));
    expect(calls.filter((c) => c.url === "/api/tts")).toHaveLength(2);
  });

  it("試し聞きを続けて押しても、鳴るのは最後の 1 回だけ", async () => {
    const pending: Array<(res: Response) => void> = [];
    route = async (url) =>
      url === "/api/tts"
        ? new Promise<Response>((resolve) => pending.push(resolve))
        : json(decided);
    renderScreen();
    await screen.findByRole("radio", { name: "やわらかい" });
    for (let i = 0; i < 5; i += 1) {
      fireEvent.click(screen.getByRole("button", { name: /試し聞き|止める/ }));
      if (screen.queryByRole("button", { name: "止める" })) {
        fireEvent.click(screen.getByRole("button", { name: "止める" }));
        fireEvent.click(screen.getByRole("button", { name: "試し聞き" }));
      }
    }
    await act(async () => {
      for (const resolve of pending) resolve(new Response(new Blob(["RIFF"])));
    });
    const audio = FakeAudio.made[0];
    // 無音の鳴らしは押すたび、合成した声を鳴らすのは最後の 1 回だけ。
    const voicePlays = audio?.play.mock.calls.length ?? 0;
    expect(voicePlays - pending.length).toBe(1);
  });

  it("保存できた時: 知らせと元に戻す。前が決めていない時は行ごと消して戻す", async () => {
    let stored: Stored = undecided;
    route = async (_url, init) => {
      const method = init?.method ?? "GET";
      if (method === "PUT") {
        stored = { ...JSON.parse(String(init?.body)), isDecided: true, updatedAt: 2 };
        return json(stored);
      }
      if (method === "DELETE") {
        stored = undecided;
        return json(undecided);
      }
      return json(stored);
    };
    renderScreen();
    fireEvent.click(await screen.findByRole("radio", { name: "低め" }));
    fireEvent.click(screen.getByRole("button", { name: "保存" }));
    expect(await screen.findByText("声を保存しました")).toBeTruthy();
    expect(screen.queryByText("まだ決めていません。", { exact: false })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "元に戻す" }));
    await waitFor(() => expect(calls.some((c) => c.init?.method === "DELETE")).toBe(true));
    expect(await screen.findByText("まだ決めていません。", { exact: false })).toBeTruthy();
    expect(screen.queryByRole("radio", { checked: true })).toBeNull();
  });

  it("保存できなかった時: 文を出し、選んだ値は残り、もう一度で同じ保存をやり直す", async () => {
    route = async (_url, init) =>
      (init?.method ?? "GET") === "PUT" ? json({ error: "x" }, 500) : json(decided);
    renderScreen();
    fireEvent.click(await screen.findByRole("radio", { name: "はきはき" }));
    fireEvent.click(screen.getByRole("button", { name: "保存" }));
    expect(await screen.findByText("声を保存できませんでした。", { exact: false })).toBeTruthy();
    expect(screen.getByRole("radio", { name: "はきはき" }).getAttribute("aria-checked")).toBe(
      "true",
    );
    fireEvent.click(screen.getByRole("button", { name: "もう一度" }));
    await waitFor(() => expect(calls.filter((c) => c.init?.method === "PUT")).toHaveLength(2));
  });

  it("オフラインの時: 文を出し、入れた内容は残る", async () => {
    renderScreen();
    fireEvent.click(await screen.findByRole("radio", { name: "はきはき" }));
    vi.stubGlobal("navigator", { ...navigator, onLine: false });
    fireEvent.click(screen.getByRole("button", { name: "保存" }));
    expect(await screen.findByText("オフラインです。", { exact: false })).toBeTruthy();
    expect(screen.getByRole("button", { name: "もう一度" })).toBeTruthy();
    expect(screen.getByRole("radio", { name: "はきはき" }).getAttribute("aria-checked")).toBe(
      "true",
    );
  });

  it("保存せずに戻ろうとした時: 確かめ、編集に戻るで残り、保存せずに閉じるで戻る", async () => {
    const { onBack } = renderScreen();
    fireEvent.click(await screen.findByRole("radio", { name: "明るい" }));
    fireEvent.click(screen.getByRole("button", { name: "戻る" }));
    expect(screen.getByRole("alertdialog", { name: "保存せずに閉じますか？" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "編集に戻る" }));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(onBack).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "戻る" }));
    fireEvent.click(screen.getByRole("button", { name: "保存せずに閉じる" }));
    await waitFor(() => expect(onBack).toHaveBeenCalledTimes(1));
  });

  it("端末やブラウザの戻る: 変更が在れば確かめ、編集に戻るなら止め、保存せずに閉じるなら通す", async () => {
    const guard: { fn: (() => Promise<boolean>) | null } = { fn: null };
    const useGuard = (fn: () => Promise<boolean>) => {
      guard.fn = fn;
    };
    render(
      <VoiceScreen
        characterId="c1"
        characterName="霜月 鈴"
        onBack={vi.fn()}
        useLeaveGuard={useGuard}
      />,
    );
    await screen.findByRole("radio", { name: "やわらかい" });
    const ask = () => {
      if (guard.fn === null) throw new Error("見張りが渡っていない");
      return guard.fn();
    };
    expect(await ask()).toBe(false);
    fireEvent.click(screen.getByRole("radio", { name: "明るい" }));
    let stay: Promise<boolean> = Promise.resolve(false);
    act(() => {
      stay = ask();
    });
    fireEvent.click(await screen.findByRole("button", { name: "編集に戻る" }));
    expect(await stay).toBe(true);
    let discard: Promise<boolean> = Promise.resolve(true);
    act(() => {
      discard = ask();
    });
    fireEvent.click(await screen.findByRole("button", { name: "保存せずに閉じる" }));
    expect(await discard).toBe(false);
  });

  it("保存している間は、端末の戻るも見出しの戻るも離れない（確かめも出さない）", async () => {
    route = async (_url, init) =>
      (init?.method ?? "GET") === "PUT" ? new Promise<Response>(() => {}) : json(decided);
    const guard: { fn: (() => Promise<boolean>) | null } = { fn: null };
    const onBack = vi.fn();
    render(
      <VoiceScreen
        characterId="c1"
        characterName="霜月 鈴"
        onBack={onBack}
        useLeaveGuard={(fn) => {
          guard.fn = fn;
        }}
      />,
    );
    fireEvent.click(await screen.findByRole("radio", { name: "明るい" }));
    fireEvent.click(screen.getByRole("button", { name: "保存" }));
    await screen.findByRole("button", { name: "保存しています" });
    if (guard.fn === null) throw new Error("見張りが渡っていない");
    expect(await guard.fn()).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "戻る" }));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(onBack).not.toHaveBeenCalled();
  });

  it("変更が無ければ、確かめずに戻る", async () => {
    const { onBack } = renderScreen();
    await screen.findByRole("radio", { name: "やわらかい" });
    fireEvent.click(screen.getByRole("button", { name: "戻る" }));
    expect(onBack).toHaveBeenCalledTimes(1);
  });

  it("保存している時: ボタンは押せない", async () => {
    route = async (_url, init) =>
      (init?.method ?? "GET") === "PUT" ? new Promise<Response>(() => {}) : json(decided);
    renderScreen();
    fireEvent.click(await screen.findByRole("radio", { name: "明るい" }));
    fireEvent.click(screen.getByRole("button", { name: "保存" }));
    expect(screen.getByRole("button", { name: "保存しています" })).toHaveProperty("disabled", true);
    expect(screen.queryByRole("button", { name: "試し聞き" })).toBeNull();
  });

  it("試し聞きで通信が無い時: オフラインの文を出すが、保存は失敗にしない", async () => {
    renderScreen();
    await screen.findByRole("radio", { name: "やわらかい" });
    vi.stubGlobal("navigator", { ...navigator, onLine: false });
    fireEvent.click(screen.getByRole("button", { name: "試し聞き" }));
    expect(await screen.findByText("オフラインです。", { exact: false })).toBeTruthy();
    expect(screen.getByRole("button", { name: "保存" })).toBeTruthy();
  });

  it("元に戻すが失敗した時: もう一度は戻す方をやり直す（選んだ値を保存し直さない）", async () => {
    let stored: Stored = decided;
    let failUndo = true;
    route = async (_url, init) => {
      const method = init?.method ?? "GET";
      if (method !== "PUT") return json(stored);
      const body = JSON.parse(String(init?.body));
      if (body.voiceType === "soft" && failUndo) return json({ error: "x" }, 500);
      stored = { ...body, isDecided: true, updatedAt: 3 };
      return json(stored);
    };
    renderScreen();
    fireEvent.click(await screen.findByRole("radio", { name: "低め" }));
    fireEvent.click(screen.getByRole("button", { name: "保存" }));
    fireEvent.click(await screen.findByRole("button", { name: "元に戻す" }));
    expect(await screen.findByText("声を保存できませんでした。", { exact: false })).toBeTruthy();
    failUndo = false;
    fireEvent.click(screen.getByRole("button", { name: "もう一度" }));
    await waitFor(() =>
      expect(screen.getByRole("radio", { name: "やわらかい" }).getAttribute("aria-checked")).toBe(
        "true",
      ),
    );
    const puts = calls
      .filter((c) => c.init?.method === "PUT")
      .map((c) => JSON.parse(String(c.init?.body)).voiceType);
    expect(puts).toEqual(["low", "soft", "soft"]);
  });

  it("元に戻すが失敗した後に試し聞きしても、もう一度は戻す方をやり直す", async () => {
    let stored: Stored = decided;
    let failUndo = true;
    route = async (url, init) => {
      const method = init?.method ?? "GET";
      if (url.includes("/api/tts")) return json({ error: "tts_not_configured" }, 503);
      if (method !== "PUT") return json(stored);
      const body = JSON.parse(String(init?.body));
      if (body.voiceType === "soft" && failUndo) return json({ error: "x" }, 500);
      stored = { ...body, isDecided: true, updatedAt: 3 };
      return json(stored);
    };
    renderScreen();
    fireEvent.click(await screen.findByRole("radio", { name: "低め" }));
    fireEvent.click(screen.getByRole("button", { name: "保存" }));
    fireEvent.click(await screen.findByRole("button", { name: "元に戻す" }));
    expect(await screen.findByText("声を保存できませんでした。", { exact: false })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "試し聞き" }));
    expect(screen.getByText("声を保存できませんでした。", { exact: false })).toBeTruthy();
    failUndo = false;
    // 試し聞きが失敗しても、保存の側のボタンは「もう一度」（戻す方のやり直し）のまま。
    const saveRetry = await waitFor(() => {
      const button = document.querySelector<HTMLButtonElement>(".v2-voice-save");
      if (button === null) throw new Error("保存のボタンが無い");
      expect(button.textContent).toBe("もう一度");
      return button;
    });
    fireEvent.click(saveRetry);
    await waitFor(() =>
      expect(screen.getByRole("radio", { name: "やわらかい" }).getAttribute("aria-checked")).toBe(
        "true",
      ),
    );
  });

  it("保存の間は選び直せない", async () => {
    route = async (_url, init) =>
      (init?.method ?? "GET") === "PUT" ? new Promise<Response>(() => {}) : json(decided);
    renderScreen();
    fireEvent.click(await screen.findByRole("radio", { name: "明るい" }));
    fireEvent.click(screen.getByRole("button", { name: "保存" }));
    expect(screen.getByRole("radio", { name: "低め" })).toHaveProperty("disabled", true);
    expect(screen.getByRole("slider", { name: "抑揚" })).toHaveProperty("disabled", true);
  });

  it("確かめのシートは手元を編集に戻るへ移し、Escape で編集に戻る", async () => {
    const { onBack } = renderScreen();
    fireEvent.click(await screen.findByRole("radio", { name: "明るい" }));
    fireEvent.click(screen.getByRole("button", { name: "戻る" }));
    expect(document.activeElement?.textContent).toBe("編集に戻る");
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(onBack).not.toHaveBeenCalled();
  });
});
