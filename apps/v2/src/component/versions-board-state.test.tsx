// 板 Versions の 15 状態を、1 つずつ画面に出して文を確かめる。
import { cleanup, fireEvent, screen } from "@testing-library/react";
import { characterContentSchema, type CharacterContent } from "@v2/db/character-version";
import { afterEach, vi } from "vitest";

import { failed, pending, stubApi, type Routes } from "../test/api-stub";
import { describeBoard } from "../test/board";
import { renderAt } from "../test/render-at";

import { CharacterEditor } from "./character-editor";
import {
  VersionsErrorState,
  VersionsLoadingState,
  VersionsScreen,
  type VersionsRow,
} from "./versions-screen";

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.unstubAllGlobals();
});

// 版の日時は日本時間で出すので、端末の時刻帯に寄らないように作る
const row = (
  id: string,
  month: number,
  day: number,
  hour: number,
  minute: number,
): VersionsRow => ({
  id,
  version: 1,
  createdAt: Date.UTC(2026, month - 1, day, hour - 9, minute),
});

const NOV7 = row("v5", 11, 7, 21, 30);
const NOV5 = row("v4", 11, 5, 23, 12);
const NOV2 = row("v3", 11, 2, 0, 41);
const OCT24 = row("v2", 10, 24, 21, 5);
const OCT19 = row("v1", 10, 19, 1, 18);
const ALL = [NOV7, NOV5, NOV2, OCT24, OCT19];

const content = (next: Partial<CharacterContent> = {}): CharacterContent => ({
  ...characterContentSchema.parse({
    name: "さくら",
    tagline: "カフェの店員",
    personality: "明るくて聞き上手。疲れている人に気づく。",
    speechStyle: "やわらかく、少しくだけた話し方。語尾は「…だよ」「…してね」。",
    greeting: "「いらっしゃい。…いつもの席、あいてるよ」",
    openingScenes: ["閉店まぎわのカフェで", "雨宿りの軒先で、ばったり"],
    prologue: "閉店まぎわのカフェ。看板の灯りを落とす前に、ドアのベルが鳴る。",
    appearance: "ゆるく巻いた茶色の髪に、花の髪飾り。白いシャツにエプロン。",
    background: "この店で働いて六年になる。店の鍵を預かっている。",
    worldSetting: "いまの東京。駅前の小さなカフェと、その先の商店街。",
    privateNotes: "閉店の札を出すのを、あなたが来るまで少し待っている。",
    tags: ["再会", "甘々"],
  }),
  ...next,
});

const detail = (_url: string) => {
  const id = _url.split("/").pop() ?? "";
  const found = ALL.find((item) => item.id === id) ?? NOV2;
  return Response.json({ id, version: 1, createdAt: found.createdAt, content: content() });
};

const versions = async (rows: VersionsRow[], current: VersionsRow, routes: Routes = []) => {
  stubApi([...routes, ["/versions/", detail]]);
  await renderAt(
    <VersionsScreen
      character={{ id: "c1", name: "さくら", revision: 2, ownerUserId: "local" }}
      currentVersionId={current.id}
      versions={rows}
    />,
    "/characters/c1/versions",
    ["/characters/c1/edit", "/chat/c1"],
  );
};

const press = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));
const THREE = [NOV5, NOV2, OCT24];

const shown = async (rows = THREE, current = NOV5, routes: Routes = []) => {
  await versions(rows, current, routes);
  await screen.findByText("カフェの店員");
};

const asking = async (routes: Routes = []) => {
  await shown(THREE, NOV5, routes);
  press("この設定に戻す");
  await screen.findByRole("alertdialog");
};

const RESTORE = "POST /api/characters/c1/restore";

const editor = async (reread: unknown) => {
  let reads = 0;
  const saved = {
    id: "c1",
    revision: 2,
    currentVersionId: "v1",
    content: content({
      personality: "明るくて聞き上手。疲れている人に気づく",
      openingScenes: ["閉店まぎわのカフェで", "雨宿りの軒先で、ばったり", "休みの日、本屋の前で"],
      appearance: "ゆるく巻いた茶色の髪に、花の髪飾り",
      background: "駅前のカフェで、朝いちばんに店を開ける",
      memoryInstruction: "いつもの注文を覚えておく。",
    }),
  };
  stubApi([
    ["GET /api/characters/c1/versions", { currentVersionId: "v1", versions: [NOV5] }],
    ["/lore", { lore: [] }],
    [
      "GET /api/characters/c1",
      () => {
        reads += 1;
        if (reads === 1 || typeof reread !== "function") return Response.json(saved);
        return reread();
      },
    ],
  ]);
  await renderAt(
    <CharacterEditor characterId="c1" ownerUserId="local" onSaved={vi.fn()} />,
    "/characters/c1/edit",
    ["/characters/c1", "/create"],
  );
  await screen.findByRole("button", { name: "保存" });
  press(/^ほか/);
  press("変更を捨てて読み直す");
  // 板は節を畳んだ画面の上にシートを重ねている
  press(/^ほか/);
};

describeBoard("Versions", {
  "前の設定と、選んだ設定の中身": { show: () => shown() },
  戻すのを確かめる時: { show: () => asking() },
  戻している間: {
    show: async () => {
      await asking([[RESTORE, pending]]);
      press("戻す");
    },
  },
  戻せなかった時: {
    show: async () => {
      await asking([[RESTORE, failed(500)]]);
      press("戻す");
      await screen.findByText("前の設定に戻せませんでした。");
    },
  },
  戻したあと: {
    show: async () => {
      await shown([NOV7, NOV5, NOV2, OCT24], NOV5, [
        [RESTORE, { id: "c1", revision: 3, versionId: NOV7.id }],
      ]);
      press("この設定に戻す");
      press("戻す");
      await screen.findByText("前の設定に戻しました");
    },
  },
  いまの設定を選んでいる時: {
    show: async () => {
      await shown();
      press("11月5日 23:12の設定を見る");
    },
  },
  前の設定がまだ無い時: { show: () => versions([NOV7], NOV7) },
  たくさんある時: {
    show: () => versions([...ALL, row("v0", 10, 1, 9, 0)], NOV7),
  },
  読み込み中: {
    show: async () => {
      await renderAt(<VersionsLoadingState characterId="c1" />, "/v", ["/characters/c1/edit"]);
    },
  },
  この設定が見つからなかった時: {
    show: async () => {
      await versions(THREE, NOV5, [["/versions/", failed(404)]]);
      await screen.findByText("この設定が見つかりませんでした。");
    },
  },
  読み込めなかった時: {
    show: async () => {
      await renderAt(<VersionsErrorState characterId="c1" onRetry={vi.fn()} />, "/v", [
        "/characters/c1/edit",
      ]);
    },
  },
  選んだ設定の中身だけ読み込めなかった時: {
    show: async () => {
      await versions(THREE, NOV5, [["/versions/", failed(500)]]);
      await screen.findByRole("button", { name: "もう一度" });
    },
  },
  変更を捨てて読み直すのを確かめる時: { show: () => editor(undefined) },
  読み直している間: {
    show: async () => {
      await editor(pending);
      press("捨てて読み直す");
    },
  },
  読み直せなかった時: {
    show: async () => {
      await editor(failed(500));
      press("捨てて読み直す");
      await screen.findByText("設定を読み直せませんでした。");
    },
  },
});
