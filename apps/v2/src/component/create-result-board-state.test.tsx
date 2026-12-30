// 板 CreateResult の 18 状態を、通信を差し替えた本物の流れで 1 つずつ出して文を確かめる。
import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { characterContentSchema } from "@v2/db/character-version";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { characterDraftKey, readCharacterDraft } from "../lib/character-draft";
import { failed, offline, pending, stubApi, type Routes } from "../test/api-stub";
import { describeBoard } from "../test/board";
import { renderAt } from "../test/render-at";

import { CreateResult } from "./create-result";
import { CreateResultFlow } from "./create-result-flow";

beforeEach(() => {
  Object.defineProperty(window, "scrollTo", { value: vi.fn(), writable: true });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  localStorage.clear();
});

const DRAFT = {
  name: "さくら",
  tagline: "カフェの店員",
  tags: ["カフェ", "花"],
  lookHair: "茶色のゆるい巻き毛",
  lookEyes: "たれ目",
  lookBody: "ふつう",
  lookOutfit: "白いシャツとエプロン",
  bio: "駅前のカフェで働いている。",
  personality: "明るくて聞き上手。常連の好みはぜんぶ覚えている。自分の話は、花の話にすり替える。",
  appearance: "ゆるく巻いた茶色の髪に、花の髪飾り。店では白いシャツに生成りのエプロン。",
  speechStyle: "やわらかい話し方。",
  prologue:
    "火曜の夜、閉店まぎわのカフェ。カウンターの花を替えていると、いつもの席に忘れ物の傘が残っていた。",
  greeting: "「いらっしゃい。\n…いつもの席、あいてるよ」",
  privateNotes: "閉店を少しだけ待っている。",
};
const FACE = "local/00000000-0000-4000-8000-000000000001.png";
const FEEDBACK = "髪飾りは仕事の時だけにして。";

const line = (event: unknown) => `${JSON.stringify(event)}\n`;
const delta = (text: string) => line({ type: "delta", text });

// open=true は、途中まで返して閉じない
const ndjson = (chunks: string[], open = false) =>
  new Response(
    new ReadableStream<Uint8Array>({
      start(controller) {
        for (const chunk of chunks) controller.enqueue(new TextEncoder().encode(chunk));
        if (!open) controller.close();
      },
    }),
  );

const done =
  (draft: Record<string, unknown> = DRAFT) =>
  () =>
    ndjson([delta(JSON.stringify(draft)), line({ type: "done", draft })]);

type Replies = {
  first?: () => Response | Promise<Response>;
  revise?: () => Response | Promise<Response>;
  face?: () => Response | Promise<Response>;
  save?: () => Response | Promise<Response>;
};

const routes = ({
  first = done(),
  revise = () => Response.json({ draft: DRAFT }),
  face = () => Response.json({ avatarRef: FACE }),
  save = () => Response.json({ id: "c1", revision: 1 }, { status: 201 }),
}: Replies = {}): Routes => [
  [
    "POST /api/characters/draft",
    (_url: string, init?: RequestInit) =>
      String(init?.body).includes('"stream":true') ? first() : revise(),
  ],
  ["POST /api/characters/new/avatar", face],
  ["POST /api/characters", save],
];

const open = async (
  replies: Replies = {},
  props: {
    avatarRef?: string;
    onBack?: () => void;
    onFinished?: () => void;
    onDiscard?: () => void;
  } = {},
) => {
  const fetchMock = stubApi(routes(replies));
  const view = await renderAt(
    <CreateResultFlow
      ownerUserId="local"
      input={{ keywords: "カフェ" }}
      onBack={vi.fn()}
      onDiscard={vi.fn()}
      {...props}
    />,
    "/characters/wizard",
    ["/chat/$id", "/characters/new"],
  );
  return { fetchMock, ...view };
};

const button = (name: string | RegExp) => screen.getByRole("button", { name });
const press = (name: string | RegExp) => fireEvent.click(button(name));
const type = (value: string) =>
  fireEvent.change(screen.getByLabelText("気になる所を、ことばで直す"), { target: { value } });
const talk = "さくらと、すぐ話しはじめる";

const ready = async (replies: Replies = {}) => {
  const opened = await open(replies);
  await screen.findByRole("button", { name: "描き直す" });
  return opened;
};

const revising = async (replies: Replies) => {
  await ready(replies);
  type(FEEDBACK);
  press("送信");
};

// jsdom の Storage は spyOn が効かないので、丸ごと差し替える
const breakStorage = () => {
  const real = window.localStorage;
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => real.getItem(key),
    setItem: () => {
      throw new Error("quota");
    },
    removeItem: (key: string) => real.removeItem(key),
    clear: () => real.clear(),
  });
};

const partialJson = [
  '{"name":"さくら","tags":["カフェ"],"lookHair":"茶色","lookEyes":"たれ目","lookBody":"ふつう",',
  '"lookOutfit":"エプロン","personality":"明るくて聞き上手。\\n常連の好みはぜんぶ覚えている。",',
];

describeBoard("CreateResult", {
  つくっている間: {
    show: async () => {
      await open({
        first: () =>
          ndjson(
            [
              ...partialJson.map(delta),
              delta('"appearance":"ゆるく巻いた茶色の髪に、花の髪飾り。",'),
              delta('"prologue":"火曜の夜、閉店まぎわのカフェ。\\nカウンターの花を'),
            ],
            true,
          ),
        face: pending,
      });
      await screen.findByText(/カウンターの花を/);
    },
  },
  できあがり: {
    show: async () => {
      await ready();
      type(FEEDBACK);
    },
  },
  ことばで直す文が長すぎる時: {
    show: async () => {
      await ready();
      type("あ".repeat(525));
    },
  },
  "「…」をひらいた時": {
    show: async () => {
      await ready();
      type(FEEDBACK);
      press(/^もっと/);
    },
  },
  ぜんぶやり直すのを確かめる時: {
    show: async () => {
      await ready();
      type(FEEDBACK);
      press(/^もっと/);
      press("ぜんぶやり直す");
    },
  },
  名前やひとことが長い時: {
    show: async () => {
      await open({
        first: done({
          ...DRAFT,
          name: "アナスタシア・フォン・ローゼンベルク",
          tagline: "港町のバーで歌っている、少し訛りの残る歌い手",
          tags: ["港町", "年上", "再会"],
        }),
      });
      await screen.findByRole("button", { name: "描き直す" });
    },
  },
  長引く時: {
    show: async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      await open({ first: pending });
      await act(() => vi.advanceTimersByTimeAsync(8000));
    },
  },
  つくれなかった時: {
    show: async () => {
      await open({ first: failed(500) });
      await screen.findByRole("alert");
    },
  },
  オフラインの時: {
    show: async () => {
      await open({ first: offline });
      await screen.findByRole("alert");
    },
  },
  途中で止まった時: {
    show: async () => {
      await open({ first: () => ndjson(partialJson.map(delta)), face: pending });
      await screen.findByRole("alert");
    },
  },
  顔がまだ届いていない時: {
    show: async () => {
      await open({ face: pending });
      await screen.findByRole("button", { name: "顔を描くのを止める" });
    },
  },
  顔だけ描けなかった時: {
    show: async () => {
      await open({ face: failed(500) });
      await screen.findByText("顔を描けませんでした。");
    },
  },
  "保存している間（「話す」を押したあと）": {
    show: async () => {
      await ready({ save: pending });
      press(talk);
    },
  },
  保存できなかった時: {
    show: async () => {
      await ready({ save: failed(500) });
      press(talk);
      await screen.findByText("キャラを保存できませんでした。");
    },
  },
  ことばで直している間: {
    show: () => revising({ revise: pending }),
  },
  ことばで直せなかった時: {
    show: async () => {
      await revising({ revise: failed(500) });
      await screen.findByText("キャラを直せませんでした。");
    },
  },
  やり直せなかった時: {
    show: async () => {
      await ready({ revise: failed(500) });
      press(/^もっと/);
      press("ぜんぶやり直す");
      press("やり直す");
      await screen.findByText("キャラをつくり直せませんでした。");
    },
  },
  つくりかけを残せない時: {
    show: async () => {
      breakStorage();
      await ready();
      // 書けなかった事は描いた後の effect で分かるので、出るまで待つ
      await screen.findByText("つくりかけを残せません。");
    },
  },
});

const calls = (fetchMock: ReturnType<typeof stubApi>, path: string) =>
  fetchMock.mock.calls.filter(([url]) => String(url) === path);

describe("できあがりの操作", () => {
  it("部品は 5 つの入力だけで描ける", async () => {
    await renderAt(
      <CreateResult
        draft={characterContentSchema.parse(DRAFT)}
        face={null}
        onSave={vi.fn()}
        onRevise={vi.fn()}
        onRedo={vi.fn()}
      />,
      "/characters/wizard",
      ["/chat/$id"],
    );
    expect(screen.getByRole("heading", { name: "さくら" })).toBeTruthy();
  });

  it("できた内容と顔の参照を、端末のつくりかけに残す", async () => {
    await ready();
    await waitFor(() =>
      expect(readCharacterDraft(characterDraftKey("local"))?.content.avatarRef).toBe(FACE),
    );
  });

  it("話すは続けて押しても保存は 1 回で、始まり方を選ばずに会話へ移る", async () => {
    const onFinished = vi.fn();
    const { fetchMock, router } = await open({}, { onFinished });
    await screen.findByRole("button", { name: "描き直す" });
    const talkButton = button(talk);
    // 描き直す前の 2 回目も止まる事を見るので、1 回の act の中で 2 回押す
    act(() => {
      talkButton.click();
      talkButton.click();
    });
    await waitFor(() => expect(router.state.location.pathname).toBe("/chat/c1"));
    expect(router.state.location.search).toEqual({});
    expect(calls(fetchMock, "/api/characters")).toHaveLength(1);
    expect(readCharacterDraft(characterDraftKey("local"))).toBeNull();
    expect(onFinished).toHaveBeenCalledTimes(1);
  });

  it("始まり方を選んで話すは newChat を付けて移る", async () => {
    const { router } = await ready();
    press("始まり方を選んで話す");
    await waitFor(() => expect(router.state.location.pathname).toBe("/chat/c1"));
    expect(router.state.location.search).toHaveProperty("newChat");
  });

  it("保存の失敗では中身を残し、もう一度で保存する", async () => {
    let attempt = 0;
    const { router } = await ready({
      save: () => {
        attempt += 1;
        return attempt === 1
          ? Response.json({ message: "失敗" }, { status: 500 })
          : Response.json({ id: "c1", revision: 1 });
      },
    });
    press(talk);
    await screen.findByText("キャラを保存できませんでした。");
    expect(readCharacterDraft(characterDraftKey("local"))?.content.name).toBe("さくら");
    press("もう一度");
    await waitFor(() => expect(router.state.location.pathname).toBe("/chat/c1"));
  });

  it("直しは今の中身と言葉を送り、顔は描き直さない", async () => {
    const { fetchMock } = await ready({
      revise: () => Response.json({ draft: { ...DRAFT, tagline: "花屋の店員" } }),
    });
    type(FEEDBACK);
    press("送信");
    await screen.findByText("花屋の店員");
    const body: unknown = JSON.parse(
      String(calls(fetchMock, "/api/characters/draft")[1]?.[1]?.body),
    );
    expect(body).toMatchObject({ feedback: FEEDBACK, base: { name: "さくら" } });
    expect(calls(fetchMock, "/api/characters/new/avatar")).toHaveLength(1);
    expect(screen.getByRole("img", { name: "さくら" }).getAttribute("src")).toContain("ref=local");
  });

  it("直しの失敗では打った文を欄に戻す", async () => {
    await revising({ revise: failed(500) });
    await screen.findByText("キャラを直せませんでした。");
    expect(screen.getByLabelText("気になる所を、ことばで直す")).toHaveValue(FEEDBACK);
  });

  it("自分の画像がある時は描く要求を出さない", async () => {
    const { fetchMock } = await open({}, { avatarRef: FACE });
    await screen.findByRole("button", { name: "描き直す" });
    expect(calls(fetchMock, "/api/characters/new/avatar")).toHaveLength(0);
  });

  it("顔を止めた後に届いた顔は使わない", async () => {
    let resolve: (response: Response) => void = () => {};
    await open({ face: () => new Promise<Response>((next) => (resolve = next)) });
    await screen.findByRole("button", { name: "顔を描くのを止める" });
    press("顔を描くのを止める");
    await act(async () => resolve(Response.json({ avatarRef: FACE })));
    expect(screen.queryByRole("img", { name: "さくら" })).toBeNull();
    expect(button("描き直す")).toBeTruthy();
  });

  it("つづきをつくるは、できた欄を送って残す", async () => {
    let attempt = 0;
    const { fetchMock } = await open({
      first: () => {
        attempt += 1;
        return attempt === 1
          ? ndjson(partialJson.map(delta))
          : done({ ...DRAFT, name: "別の名前" })();
      },
    });
    await screen.findByText("途中で止まりました。");
    press("つづきをつくる");
    await screen.findByRole("button", { name: talk });
    const body: unknown = JSON.parse(
      String(calls(fetchMock, "/api/characters/draft")[1]?.[1]?.body),
    );
    expect(body).toMatchObject({ base: { name: "さくら" } });
  });

  it("つくりかけを削除すると端末から消えて、入力の画面へ戻る", async () => {
    const onDiscard = vi.fn();
    await open({}, { onDiscard });
    await screen.findByRole("button", { name: "描き直す" });
    press(/^もっと/);
    press("つくりかけを削除");
    press("削除する");
    expect(readCharacterDraft(characterDraftKey("local"))).toBeNull();
    expect(onDiscard).toHaveBeenCalledTimes(1);
  });

  it("細かく編集は、つくりかけを持って編集の画面へ移る", async () => {
    const { router } = await ready();
    press(/^もっと/);
    press("細かく編集");
    await waitFor(() => expect(router.state.location.pathname).toBe("/characters/new"));
    expect(readCharacterDraft(characterDraftKey("local"))?.content.tags).toEqual(["カフェ", "花"]);
  });

  it("上限を超えた欄は、つづきをつくる時に持ち越さない", async () => {
    let attempt = 0;
    const long = "あ".repeat(41);
    const { fetchMock } = await open({
      first: () => {
        attempt += 1;
        return attempt === 1 ? ndjson([delta(`{"name":"${long}","tagline":"聞き役",`)]) : done()();
      },
    });
    await screen.findByText("途中で止まりました。");
    press("つづきをつくる");
    await screen.findByRole("button", { name: talk });
    const body = String(calls(fetchMock, "/api/characters/draft")[1]?.[1]?.body);
    expect(body).toContain("聞き役");
    expect(body).not.toContain(long);
    expect(screen.getByRole("heading", { name: "さくら" })).toBeTruthy();
  });

  it("直しが断られた理由を画面に出す", async () => {
    await revising({
      revise: () => Response.json({ message: "断った理由" }, { status: 422 }),
    });
    expect(await screen.findByText("断った理由")).toBeTruthy();
  });

  it("自分の画像を送っている間は話せない", async () => {
    vi.stubGlobal("URL", Object.assign(URL, { createObjectURL: () => "blob:x" }));
    let uploads = 0;
    await ready({
      face: () => {
        uploads += 1;
        return uploads === 1 ? Response.json({ avatarRef: FACE }) : new Promise<Response>(() => {});
      },
    });
    const file = new File([new Uint8Array([1, 2])], "a.png", { type: "image/png" });
    fireEvent.change(screen.getByLabelText("顔にする画像のファイル"), {
      target: { files: [file] },
    });
    await screen.findByText("顔を送っています");
    expect(button(talk)).toBeDisabled();
  });
});
