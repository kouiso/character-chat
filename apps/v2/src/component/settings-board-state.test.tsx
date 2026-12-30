// 板 Settings の状態を 1 つずつ出し、板の文が画面にあることを確かめる。
import { cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, vi } from "vitest";

import { describeBoard } from "../test/board";
import { renderAt } from "../test/render-at";

import {
  SettingsErrorState,
  SettingsLoadingState,
  SettingsScreen,
  type UserSettings,
} from "./settings-screen";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const settings: UserSettings = {
  chatMode: "standard",
  style: "balanced",
  narrationPov: "first",
  replyStyle: "normal",
  voiceAutoplay: false,
  handedness: "right",
};

const open = async (node: React.ReactNode) => {
  await renderAt(node, "/settings", ["/my"]);
};

const failSave = async (press: () => HTMLElement) => {
  vi.stubGlobal("fetch", async () => new Response("{}", { status: 500 }));
  await open(<SettingsScreen settings={settings} />);
  fireEvent.click(press());
  await screen.findByRole("alert");
};

describeBoard("Settings", {
  ふだん: { show: () => open(<SettingsScreen settings={settings} />) },
  "読み込んでいる間（読めるまで押せない）": { show: () => open(<SettingsLoadingState />) },
  設定を読めなかった時: { show: () => open(<SettingsErrorState onRetry={() => {}} />) },
  保存できなかった時: {
    show: () => failSave(() => screen.getByRole("switch", { name: "声を自動で再生" })),
  },
  持つ手を保存できなかった時: {
    show: () => failSave(() => screen.getByRole("radio", { name: "左" })),
  },
});
