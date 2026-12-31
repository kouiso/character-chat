// 板 Voice の 13 状態を 1 件ずつ出す。
import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, vi } from "vitest";

import { PREVIEW_SLOW_MS } from "../hook/use-voice-editor";
import { failed, offline, pending, stubApi } from "../test/api-stub";
import { describeBoard } from "../test/board";
import { renderAt } from "../test/render-at";
import { VoiceScreen } from "./voice-screen";

const decided = {
  voiceType: "soft",
  speedStep: 2,
  pitchStep: 3,
  intonationStep: 4,
  isDecided: true,
  updatedAt: 1,
};

class FakeAudio {
  src = "";
  onended: (() => void) | null = null;
  play = async () => {};
  pause = () => {};
}

type Options = { get?: unknown; put?: unknown; tts?: unknown };

const open = async ({ get = decided, put = decided, tts = pending }: Options = {}) => {
  vi.stubGlobal("Audio", FakeAudio);
  vi.stubGlobal(
    "URL",
    Object.assign(URL, { createObjectURL: () => "blob:voice", revokeObjectURL: () => {} }),
  );
  stubApi([
    ["PUT /api/characters/c1/voice", put],
    ["/voice", get],
    ["/api/tts", tts],
  ]);
  await renderAt(
    <VoiceScreen
      characterId="c1"
      characterName="霜月 鈴"
      greeting="「よろしくね」"
      onBack={() => {}}
    />,
    "/voice-of-c1",
    [],
  );
};

const press = async (name: string) => fireEvent.click(await screen.findByRole("button", { name }));
const change = async () => fireEvent.click(await screen.findByRole("radio", { name: "明るい" }));

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describeBoard("Voice", {
  声を決めてある時: {
    show: async () => {
      await open();
      await screen.findByRole("radiogroup");
    },
  },
  まだ声を決めていない時: {
    show: async () => {
      await open({ get: { ...decided, voiceType: "calm", isDecided: false, updatedAt: null } });
      await screen.findByRole("radiogroup");
    },
  },
  試し聞きを待っている時: {
    show: async () => {
      await open();
      await press("試し聞き");
    },
  },
  試し聞きに時間がかかっている時: {
    show: async () => {
      await open();
      await screen.findByRole("radiogroup");
      vi.useFakeTimers();
      fireEvent.click(screen.getByRole("button", { name: "試し聞き" }));
      await act(() => vi.advanceTimersByTimeAsync(PREVIEW_SLOW_MS));
    },
  },
  試し聞きをしている時: {
    show: async () => {
      await open({ tts: () => new Response(new Blob(["x"])) });
      await press("試し聞き");
      await screen.findByText("いまの設定で読み上げています");
    },
  },
  保存している時: {
    show: async () => {
      await open({ put: pending });
      await press("保存");
    },
  },
  保存できた時: {
    show: async () => {
      await open();
      await change();
      await press("保存");
      await screen.findByText("声を保存しました");
    },
  },
  保存せずに戻ろうとした時: {
    show: async () => {
      await open();
      await change();
      await press("戻る");
      await screen.findByRole("alertdialog");
    },
  },
  読み込んでいる時: {
    show: async () => {
      await open({ get: pending });
    },
  },
  オフラインの時: {
    show: async () => {
      await open({ put: offline });
      await press("保存");
      await screen.findByRole("alert");
    },
  },
  声を出せなかった時: {
    show: async () => {
      await open({ tts: failed(500) });
      await press("試し聞き");
      await screen.findByRole("alert");
    },
  },
  保存できなかった時: {
    show: async () => {
      await open({ put: failed(500) });
      await press("保存");
      await screen.findByRole("alert");
    },
  },
  読み込めなかった時: {
    show: async () => {
      await open({ get: failed(500) });
      await screen.findByRole("button", { name: "もう一度" });
    },
  },
});
