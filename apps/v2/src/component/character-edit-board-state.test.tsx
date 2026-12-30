// 板 CharacterEdit の 37 状態を、1 つずつ画面に出して文を確かめる。
import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { characterContentSchema, type CharacterContent } from "@v2/db/character-version";
import { afterEach, beforeEach, vi } from "vitest";

import { characterDraftKey, type CharacterDraft } from "../lib/character-draft";
import { dismissToast } from "../lib/toast";
import { failed, pending, stubApi, type Routes } from "../test/api-stub";
import { describeBoard } from "../test/board";
import { renderAt } from "../test/render-at";

import { AVATAR_DRAW_SLOW_MS } from "./character-avatar-picker";
import { CharacterEditor } from "./character-editor";
import { ToastHost } from "./toast";

const album = vi.hoisted(() => ({ list: vi.fn() }));
vi.mock("../lib/avatar-album", () => ({ listAvatarCandidates: album.list }));

beforeEach(() => {
  Object.defineProperty(window, "scrollTo", { value: vi.fn(), writable: true });
  vi.stubGlobal(
    "URL",
    Object.assign(URL, { createObjectURL: () => "blob:x", revokeObjectURL: vi.fn() }),
  );
});
afterEach(() => {
  cleanup();
  dismissToast();
  localStorage.clear();
  album.list.mockReset();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const sakura = (next: Partial<CharacterContent> = {}): CharacterContent => ({
  ...characterContentSchema.parse({
    name: "さくら",
    tagline: "カフェの店員",
    bio: "駅前のカフェで、朝いちばんに店を開ける。常連の注文は顔で覚えていて、疲れていそうな日は、何も聞かずに甘いほうを出してくる。",
    personality: "明るくて聞き上手。疲れている人に気づく",
    speechStyle: "やわらかく、少しくだけた話し方。語尾は「…だよ」「…してね」。常連には冗談も言う。",
    greeting: "「いらっしゃい。…いつもの席、あいてるよ」",
    openingScenes: ["閉店まぎわのカフェで", "雨宿りの軒先で、ばったり", "休みの日、本屋の前で"],
    prologue: "閉店まぎわのカフェ。看板の灯りを落とす前に、ドアのベルが鳴る。",
    appearance: "ゆるく巻いた茶色の髪に、花の髪飾り",
    lookHair: "茶色・ゆるいウェーブ・花の髪飾り",
    lookEyes: "明るい色・たれ目",
    lookBody: "ふつう",
    lookOutfit: "白いシャツとエプロン",
    background: "駅前のカフェで、朝いちばんに店を開ける",
    worldSetting: "いまの東京。駅前の小さなカフェと、その先の商店街。",
    privateNotes: "閉店の札を出すのを、あなたが来るまで少し待っている。",
    memoryInstruction: "いつもの注文と、疲れていた日のことを覚えておく。",
    tags: ["再会", "甘々"],
  }),
  ...next,
});

const press = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));
const type = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });

const VERSIONS = {
  currentVersionId: "v1",
  versions: [{ id: "v1", version: 1, createdAt: Date.UTC(2026, 10, 5, 14, 12) }],
};

const edit = async (
  content: CharacterContent = sakura(),
  routes: Routes = [],
  { copied = false, ready = true } = {},
) => {
  stubApi([
    ...routes,
    ["GET /api/characters/c1/versions", VERSIONS],
    ["/lore", { lore: [] }],
    ["GET /api/characters/c1", { id: "c1", revision: 2, currentVersionId: "v1", content }],
  ]);
  await renderAt(
    <>
      <CharacterEditor characterId="c1" ownerUserId="local" copied={copied} onSaved={vi.fn()} />
      <ToastHost />
    </>,
    "/characters/c1/edit",
    ["/characters/c1", "/create"],
  );
  if (ready) await screen.findByRole("button", { name: "保存" });
};

const create = async (content: CharacterContent) => {
  const draft: CharacterDraft = {
    schemaVersion: 1,
    expectedRevision: 0,
    content,
    tagsText: "",
  };
  localStorage.setItem(characterDraftKey("local"), JSON.stringify(draft));
  stubApi([]);
  await renderAt(<CharacterEditor ownerUserId="local" onSaved={vi.fn()} />, "/characters/new", [
    "/characters/create",
  ]);
};

const opened = async (title: string, content?: CharacterContent) => {
  await edit(content);
  press(new RegExp(`^${title}`));
};

const openAlbum = async (list: () => Promise<unknown>) => {
  album.list.mockImplementation(list);
  await edit();
  press("顔を変える");
  press("アルバムから選ぶ");
};

const drawFace = async (reply: unknown) => {
  await edit(sakura(), [["POST /api/characters/c1/avatar", reply]]);
  press("顔を変える");
  press("描き直す");
};

const sendFace = async (reply: unknown) => {
  await edit(sakura(), [["POST /api/characters/c1/avatar", reply]]);
  const file = new File([new Uint8Array([1, 2])], "a.png", { type: "image/png" });
  fireEvent.change(screen.getByLabelText("顔にする画像のファイル"), { target: { files: [file] } });
};

const saveWith = async (reply: unknown) => {
  await edit(sakura(), [["PUT /api/characters/c1", reply]]);
  press("保存");
};

// jsdom の Storage は spyOn が効かないので、丸ごと差し替える
const breakStorage = (method: "setItem" | "removeItem") => {
  const real = window.localStorage;
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => real.getItem(key),
    setItem: (key: string, value: string) => real.setItem(key, value),
    removeItem: (key: string) => real.removeItem(key),
    clear: () => real.clear(),
    [method]: () => {
      throw new Error("storage");
    },
  });
};

const MANY_TAGS = [
  "再会",
  "甘々",
  "年下",
  "店員",
  "カフェ",
  "花",
  "焼き菓子",
  "聞き上手",
  "世話焼き",
  "照れ屋",
  "敬語",
  "方言なし",
  "夜型",
  "雨の日",
  "紅茶",
  "片付け",
  "常連",
  "ふたりきり",
  "手紙",
  "おやすみ",
];

describeBoard("CharacterEdit", {
  "編集（節を畳んだ所）": { show: () => edit() },
  "「きほん」をひらいた時": { show: () => opened("きほん") },
  "「性格と話し方」をひらいた時": {
    show: () =>
      opened(
        "性格と話し方",
        sakura({
          personality: "明るくて聞き上手。疲れている人に気づくと、何も聞かずに甘いほうを出す。",
        }),
      ),
  },
  "「始まり」をひらいた時": { show: () => opened("始まり") },
  "「見た目」をひらいた時": {
    show: () =>
      opened(
        "見た目",
        sakura({
          appearance:
            "ゆるく巻いた茶色の髪に、花の髪飾り。白いシャツの上に、店のエプロンをつけている。",
        }),
      ),
  },
  "「背景と世界」をひらいた時": {
    show: () =>
      opened(
        "背景と世界",
        sakura({
          background:
            "この店で働いて六年になる。店の鍵を預かっていて、開けるのも閉めるのもひとり。",
        }),
      ),
  },
  "「秘めた面」をひらいた時": { show: () => opened("秘めた面") },
  "「記憶」をひらいた時": { show: () => opened("記憶") },
  "「ほか」をひらいた時": {
    show: async () => {
      await opened("ほか");
      await screen.findByText("11月5日");
    },
  },
  "「顔を変える」をひらいた時": {
    show: async () => {
      await edit();
      press("顔を変える");
    },
  },
  "「アルバムから選ぶ」を押した時": {
    show: async () => {
      await openAlbum(async () => [{ messageId: "m1", imageUrl: "/api/media/m1" }]);
      await screen.findByRole("button", { name: "これにする" });
    },
  },
  アルバムを読み込んでいる間: { show: () => openAlbum(() => new Promise(() => {})) },
  "アルバムに、まだ画像が無い時": {
    show: async () => {
      await openAlbum(async () => []);
      await screen.findByText("この子の画像は、まだありません。");
    },
  },
  アルバムを読み込めなかった時: {
    show: async () => {
      await openAlbum(() => Promise.reject(new Error("x")));
      await screen.findByText("アルバムを読み込めませんでした。");
    },
  },
  "「描き直す」を押して、顔を描いている間": { show: () => drawFace(pending) },
  顔を描くのが長引いている時: {
    show: async () => {
      await edit(sakura(), [["POST /api/characters/c1/avatar", pending]]);
      vi.useFakeTimers();
      press("顔を変える");
      press("描き直す");
      act(() => {
        vi.advanceTimersByTime(AVATAR_DRAW_SLOW_MS);
      });
    },
  },
  顔を描けなかった時: {
    show: async () => {
      await drawFace(failed(502));
      await screen.findByText("顔を描けませんでした。");
    },
  },
  顔を描くのを止めた時: {
    show: async () => {
      await drawFace(pending);
      press("顔を描くのを止める");
    },
  },
  自分用にコピーして着いた直後: {
    show: async () => {
      await edit(
        sakura({
          name: "霜月 鈴",
          tagline: "夜型のイラストレーター",
          personality: "口数は少ない。そっけないが、面倒見がいい",
          appearance: "白と黒の髪。黒いジャケット",
        }),
        [],
        { copied: true },
      );
      await screen.findByText("自分用にコピーしました");
    },
  },
  保存している間: { show: () => saveWith(pending) },
  保存したあと: {
    show: async () => {
      await saveWith({ id: "c1", revision: 3 });
      await screen.findByText("保存しました");
    },
  },
  入れた内容を確かめる時: {
    show: async () => {
      await edit();
      press(/^きほん/);
      press(/^性格と話し方/);
      type("名前", "");
      type(
        "足すタグ",
        "閉店後のカフェでふたりきりになると少し甘えてくる、花と焼き菓子が好きな、近所のカフェの年下の店員さんで、雨の日は遅くまで開けている",
      );
      type("話し方", "あ".repeat(501));
    },
  },
  "1 行の欄が上限の 8 割を超えた時（名前 34 / 40）": {
    show: () =>
      opened(
        "きほん",
        sakura({ name: "アナスタシア・エレオノーラ・フォン・ローゼンベルク＝ヴァレンティーナ" }),
      ),
  },
  "タグが 20 個ある時": { show: () => opened("きほん", sakura({ tags: MANY_TAGS })) },
  保存できなかった時: {
    show: async () => {
      await saveWith(failed(500));
      await screen.findByText("キャラを保存できませんでした。");
    },
  },
  ほかの画面で変わっていた時: {
    show: async () => {
      await saveWith(failed(409));
      await screen.findByRole("button", { name: "読み直す" });
    },
  },
  保存せずに戻ろうとした時: {
    show: async () => {
      await edit();
      press(/^きほん/);
      type("足すタグ", "");
      press("タグ「甘々」を外す");
      press("タグを足す");
      type("足すタグ", "甘々");
      press("タグを足す");
      press("タグ「再会」を外す");
      type("足すタグ", "再会");
      press("タグを足す");
      press(/^きほん/);
      fireEvent.click(screen.getByRole("link", { name: "戻る" }));
      await screen.findByText("保存せずに閉じますか？");
    },
  },
  入れた内容をとっておけない時: {
    show: async () => {
      await edit();
      breakStorage("setItem");
      press(/^きほん/);
      type("名前", "さくら2");
      await screen.findByText("入れた内容をとっておけません。");
    },
  },
  名前やひとことが長い時: {
    show: () =>
      edit(
        sakura({
          name: "アナスタシア・フォン・ローゼンベルク",
          tagline: "港町のバーで歌っている、少し訛りの残る歌い手",
        }),
      ),
  },
  "新しくつくる時（つくりかけを戻した所）": {
    show: () =>
      create(
        sakura({
          personality: "明るくて聞き上手",
          openingScenes: ["閉店まぎわのカフェで"],
          background: "",
          worldSetting: "",
          privateNotes: "",
        }),
      ),
  },
  つくりかけを削除できなかった時: {
    show: async () => {
      await create(sakura());
      breakStorage("removeItem");
      press("つくりかけを削除");
      press("削除する");
    },
  },
  読み込み中: {
    show: () => edit(sakura(), [["GET /api/characters/c1", pending]], { ready: false }),
  },
  読み込めなかった時: {
    show: async () => {
      await edit(sakura(), [["GET /api/characters/c1", failed(500)]], { ready: false });
      await screen.findByRole("button", { name: "もう一度" });
    },
  },
  この子が見つからなかった時: {
    show: async () => {
      await edit(sakura(), [["GET /api/characters/c1", failed(404)]], { ready: false });
      await screen.findByRole("link", { name: "つくるへ戻る" });
    },
  },
  顔を送っている間: { show: () => sendFace(pending) },
  顔を送れなかった時: {
    show: async () => {
      await sendFace(() =>
        Response.json(
          { message: "顔を送れませんでした。もう一度試してください。" },
          { status: 502 },
        ),
      );
      await screen.findByRole("button", { name: "もう一度" });
    },
  },
  "「絵の見た目」が空で描けない時": {
    show: async () => {
      await edit(sakura({ lookHair: "", lookEyes: "", lookBody: "", lookOutfit: "" }));
      press("顔を変える");
      press("描き直す");
    },
  },
});
