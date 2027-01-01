// 板 CreateResult の 18 状態を、通信を差し替えた本物の流れで 1 つずつ出して文を確かめる。
import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { characterContentSchema } from "@v2/db/character-version";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  characterDraftKey,
  EMPTY_CHARACTER_CONTENT,
  readCharacterDraft,
} from "../lib/character-draft";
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
    // 板は、保存している間と保存の失敗で「始まり方を選んで話す」を出さない
    expect(screen.queryByRole("button", { name: "始まり方を選んで話す" })).toBeNull();
    await screen.findByText("キャラを保存できませんでした。");
    expect(screen.queryByRole("button", { name: "始まり方を選んで話す" })).toBeNull();
    // 板では、失敗の札は下のボタンの帯より上にある
    expect(screen.getByRole("alert").closest(".v2-result-actions")).toBeNull();
    expect(readCharacterDraft(characterDraftKey("local"))?.content.name).toBe("さくら");
    press("もう一度");
    await waitFor(() => expect(router.state.location.pathname).toBe("/chat/c1"));
  });

  it("応答だけ失った後に直して「もう一度」を押すと、同じ作成 ID で直した中身を送る", async () => {
    let attempt = 0;
    const { fetchMock, router } = await ready({
      revise: () => Response.json({ draft: { ...DRAFT, tagline: "花屋の店員" } }),
      save: () => {
        attempt += 1;
        if (attempt === 1) throw new TypeError("offline");
        return Response.json({ id: "c1", revision: 2 }, { status: 201 });
      },
    });
    press(talk);
    await screen.findByText("キャラを保存できませんでした。");
    const createId = readCharacterDraft(characterDraftKey("local"))?.createId;
    type(FEEDBACK);
    press("送信");
    await screen.findByText("花屋の店員");
    press("もう一度");
    await waitFor(() => expect(router.state.location.pathname).toBe("/chat/c1"));
    const sent = calls(fetchMock, "/api/characters");
    expect(sent).toHaveLength(2);
    expect(createId).toBeTruthy();
    for (const call of sent) {
      expect(call[1]?.headers).toMatchObject({ "Idempotency-Key": createId });
    }
    expect(bodyOf(sent[1])).toContain("花屋の店員");
  });

  it("保存で顔が見つからない時は、理由と描き直す案内を出す", async () => {
    await ready({
      save: () =>
        Response.json(
          {
            code: "avatar_missing",
            message: "選んだ顔の画像が見つかりません。画像を選び直してください。",
          },
          { status: 409 },
        ),
    });
    press(talk);
    await screen.findByText("キャラを保存できませんでした。");
    expect(screen.getByRole("alert").textContent).toContain(
      "選んだ顔の画像が見つかりません。画像を選び直してください。上の「描き直す」でも作れます。このまま顔なしでも保存できます。",
    );
  });

  it("直す言葉の字数は上限の 8 割を超えると出る", async () => {
    await ready();
    type("あ".repeat(400));
    expect(screen.queryByText("400 / 500")).toBeNull();
    type("あ".repeat(401));
    expect(screen.getByText("401 / 500")).toBeTruthy();
  });

  it("描かない時に長引いたら「まだつくっています」を出し、1 行目の説明を消す", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await open({ first: pending }, { avatarRef: FACE });
    await act(() => vi.advanceTimersByTimeAsync(8000));
    expect(screen.getByText("まだつくっています")).toBeTruthy();
    expect(screen.queryByText(/できた所から読めます/)).toBeNull();
    expect(screen.getByText(/止めても、入れた内容は残ります/)).toBeTruthy();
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

  it("保存の応答より先に顔が届いても、保存していない顔は出さない", async () => {
    const face = deferred();
    const save = deferred();
    const { fetchMock, router } = await open({ face: face.reply, save: save.reply });
    await screen.findByRole("button", { name: "顔を描くのを止める" });
    press(talk);
    await act(async () => face.resolve(Response.json({ avatarRef: FACE })));
    // 送った中身に顔が無いので、画面にも出さない
    expect(bodyOf(calls(fetchMock, "/api/characters")[0])).toContain('"avatarRef":null');
    expect(screen.queryByRole("img", { name: "さくら" })).toBeNull();
    await act(async () => save.resolve(Response.json({ id: "c1", revision: 1 }, { status: 201 })));
    await waitFor(() => expect(router.state.location.pathname).toBe("/chat/c1"));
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
    // 消す操作は共通の暗い赤と赤い図像
    expect(button("削除する")).toHaveClass("v2-confirm-delete");
    expect(button("削除する").querySelector("svg")).not.toBeNull();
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

const OTHER = "別のタブの下書き";
const draftKey = () => characterDraftKey("local");
type Call = ReturnType<typeof calls>[number];
const bodyOf = (call: Call | undefined) => String(call?.[1]?.body);
const signalOf = (call: Call | undefined) => call?.[1]?.signal;
const deferred = () => {
  let resolve: (response: Response) => void = () => {};
  const promise = new Promise<Response>((next) => (resolve = next));
  return { reply: () => promise, resolve: (response: Response) => resolve(response) };
};
const pickFile = () =>
  fireEvent.change(screen.getByLabelText("顔にする画像のファイル"), {
    target: { files: [new File([new Uint8Array([1])], "a.png", { type: "image/png" })] },
  });
const redo = () => {
  press(/^もっと/);
  press("ぜんぶやり直す");
  press("やり直す");
};

describe("できあがりの崩れやすい所", () => {
  it("空の必須の欄は持ち越さず、つづきから中身を出す", async () => {
    let attempt = 0;
    const { fetchMock } = await open({
      first: () => {
        attempt += 1;
        return attempt === 1
          ? ndjson([delta('{"name":"さくら","personality":"","tags":[""],')])
          : done()();
      },
    });
    await screen.findByText("途中で止まりました。");
    press("つづきをつくる");
    await screen.findByRole("button", { name: talk });
    const body = bodyOf(calls(fetchMock, "/api/characters/draft")[1]);
    expect(body).not.toContain('"personality"');
    expect(body).not.toContain('"tags"');
  });

  it("空の札は持ち越さず、次の下書きの札を出す", async () => {
    let attempt = 0;
    const { fetchMock } = await open({
      first: () => {
        attempt += 1;
        return attempt === 1 ? ndjson([delta('{"name":"さくら","tags":[],')]) : done()();
      },
    });
    await screen.findByText("途中で止まりました。");
    press("つづきをつくる");
    await screen.findByRole("button", { name: talk });
    expect(bodyOf(calls(fetchMock, "/api/characters/draft")[1])).not.toContain('"tags"');
    expect(screen.getByText("花")).toBeTruthy();
  });

  it.each([
    ["名前の無いつづき", ['{"personality":"静か",', '"appearance":"黒髪",', '"greeting":"やあ",']],
    ["名前が最後", ['{"personality":"静か",', '"appearance":"黒髪",', '"name":"ハル",']],
  ])("顔の要求は 1 回だけ: %s", async (_case, parts) => {
    let attempt = 0;
    const { fetchMock } = await open({
      first: () => {
        attempt += 1;
        // 1 回目は性格の前に切れるので、顔は頼まない
        return attempt === 1
          ? ndjson([delta('{"tagline":"聞き役",')])
          : ndjson(parts.map(delta), true);
      },
      face: pending,
    });
    await screen.findByText("途中で止まりました。");
    press("つづきをつくる");
    await screen.findByText(/黒髪/);
    await act(async () => {});
    expect(calls(fetchMock, "/api/characters/new/avatar")).toHaveLength(1);
  });

  it("中身にならない下書きは、つくれなかったと出す", async () => {
    await open({ first: done({ ...DRAFT, name: "" }) });
    expect(await screen.findByText("キャラをつくれませんでした。")).toBeTruthy();
  });

  it("残した欄は、文も顔も次の下書きより優先する", async () => {
    let attempt = 0;
    const { fetchMock } = await open({
      first: () => {
        attempt += 1;
        return attempt === 1
          ? ndjson(partialJson.map(delta))
          : ndjson([delta('{"name":"別の名前","lookHair":"金","personality":"別の性格"')], true);
      },
      face: pending,
    });
    await screen.findByText("途中で止まりました。");
    press("つづきをつくる");
    await waitFor(() => expect(calls(fetchMock, "/api/characters/new/avatar")).toHaveLength(2));
    expect(screen.getByText("さくら")).toBeTruthy();
    expect(screen.queryByText("別の名前")).toBeNull();
    expect(bodyOf(calls(fetchMock, "/api/characters/new/avatar")[1])).toContain("茶色");
  });

  it("2 回止まっても、先に残した欄を後の値で上書きしない", async () => {
    let attempt = 0;
    const { fetchMock } = await open({
      first: () => {
        attempt += 1;
        if (attempt === 1) return ndjson([delta('{"name":"さくら",')]);
        if (attempt === 2) return ndjson([delta('{"name":"ハル","bio":"花が好き。",')]);
        return done({ ...DRAFT, name: "別の名前", bio: "別の紹介" })();
      },
    });
    await screen.findByText("途中で止まりました。");
    press("つづきをつくる");
    await waitFor(() => expect(calls(fetchMock, "/api/characters/draft")).toHaveLength(2));
    await screen.findByText("途中で止まりました。");
    press("つづきをつくる");
    await screen.findByRole("button", { name: /すぐ話しはじめる/ });
    const body: unknown = JSON.parse(bodyOf(calls(fetchMock, "/api/characters/draft")[2]));
    expect(body).toMatchObject({ base: { name: "さくら", bio: "花が好き。" } });
    expect(screen.getByRole("heading", { name: "さくら" })).toBeTruthy();
  });

  it("候補が替わったら、古い顔の要求を止めて描き直す", async () => {
    const second = '{"name":"ハル","lookHair":"金","personality":"静か",';
    const { fetchMock } = await open({
      first: () =>
        ndjson(
          [...partialJson.map(delta), line({ type: "reset" }), delta("{"), delta(second.slice(1))],
          true,
        ),
      face: pending,
    });
    await waitFor(() => expect(calls(fetchMock, "/api/characters/new/avatar")).toHaveLength(2));
    const faces = calls(fetchMock, "/api/characters/new/avatar");
    expect(signalOf(faces[0])?.aborted).toBe(true);
    expect(bodyOf(faces[1])).toContain("金");
  });

  it("候補が替わった後のできあがりに、前の子の顔を出さない", async () => {
    let stream: ReadableStreamDefaultController<Uint8Array> | undefined;
    let drawn = 0;
    await open({
      first: () =>
        new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              stream = controller;
            },
          }),
        ),
      face: () => {
        drawn += 1;
        return drawn === 1 ? Response.json({ avatarRef: FACE }) : new Promise<Response>(() => {});
      },
    });
    const send = (text: string) => act(async () => stream?.enqueue(new TextEncoder().encode(text)));
    await send(partialJson.map(delta).join(""));
    await waitFor(() => expect(drawn).toBe(1));
    await send(line({ type: "reset" }) + delta("{"));
    await send(line({ type: "done", draft: { ...DRAFT, name: "ハル" } }));
    await screen.findByRole("heading", { name: "ハル" });
    expect(screen.queryByRole("img", { name: "ハル" })).toBeNull();
  });

  it("止めるは、下書きと顔の要求を中断して戻る", async () => {
    const onBack = vi.fn();
    const { fetchMock } = await open(
      { first: () => ndjson(partialJson.map(delta), true), face: pending },
      { onBack },
    );
    await waitFor(() => expect(calls(fetchMock, "/api/characters/new/avatar")).toHaveLength(1));
    press("止める");
    expect(signalOf(calls(fetchMock, "/api/characters/draft")[0])?.aborted).toBe(true);
    expect(signalOf(calls(fetchMock, "/api/characters/new/avatar")[0])?.aborted).toBe(true);
    expect(onBack).toHaveBeenCalledTimes(1);
  });

  it("ぜんぶやり直すが通ると、中身と顔が替わる", async () => {
    let drawn = 0;
    const { fetchMock } = await ready({
      revise: () => Response.json({ draft: { ...DRAFT, name: "ハル", lookHair: "金" } }),
      face: () => {
        drawn += 1;
        return drawn === 1 ? Response.json({ avatarRef: FACE }) : new Promise<Response>(() => {});
      },
    });
    await screen.findByRole("img", { name: "さくら" });
    redo();
    expect(await screen.findByRole("heading", { name: "ハル" })).toBeTruthy();
    // 前の子の顔は残さない
    expect(screen.queryByRole("img", { name: "ハル" })).toBeNull();
    await waitFor(() => expect(calls(fetchMock, "/api/characters/new/avatar")).toHaveLength(2));
    expect(bodyOf(calls(fetchMock, "/api/characters/new/avatar")[1])).toContain("金");
  });

  it("保存できた後に移れなくても、もう一度で 2 人目をつくらない", async () => {
    const { fetchMock, router } = await ready();
    vi.spyOn(router, "navigate").mockRejectedValueOnce(new Error("移れない"));
    press(talk);
    await screen.findByText("会話を開けませんでした。");
    press("もう一度");
    await waitFor(() => expect(router.state.location.pathname).toBe("/chat/c1"));
    expect(calls(fetchMock, "/api/characters")).toHaveLength(1);
  });

  it("保存できた後に移れない時は、中身を変える操作を止めて移動だけやり直せる", async () => {
    let revisions = 0;
    const { fetchMock, router } = await open({
      face: failed(500),
      revise: () => {
        revisions += 1;
        return Response.json({}, { status: 500 });
      },
    });
    await screen.findByText("顔を描けませんでした。");
    type(FEEDBACK);
    press("送信");
    await screen.findByText("キャラを直せませんでした。");
    redo();
    await screen.findByText("キャラをつくり直せませんでした。");
    localStorage.setItem(draftKey(), OTHER);
    press(/^もっと/);
    press("細かく編集");
    await screen.findByText("別の画面に、つくりかけがあります。");
    vi.spyOn(router, "navigate").mockRejectedValueOnce(new Error("移れない"));
    press(talk);
    await screen.findByText("会話を開けませんでした。");
    expect(screen.queryByText("キャラを保存できませんでした。")).toBeNull();
    type(FEEDBACK);
    expect(button("送信")).toBeDisabled();
    // 直し・やり直しの「もう一度」と、下の「もう一度」。顔は保存で止まって「描き直す」に戻る
    const retries = screen.getAllByRole("button", { name: "もう一度" });
    expect(retries.filter((retry) => !retry.hasAttribute("disabled"))).toHaveLength(1);
    expect(retries).toHaveLength(3);
    expect(button("描き直す")).toBeDisabled();
    expect(button(/^もっと/)).toBeDisabled();
    expect(screen.queryByRole("button", { name: "この子で置き換える" })).toBeNull();
    expect(button("始まり方を選んで話す")).toBeEnabled();
    press("始まり方を選んで話す");
    await waitFor(() => expect(router.state.location.pathname).toBe("/chat/c1"));
    expect(calls(fetchMock, "/api/characters")).toHaveLength(1);
    expect(revisions).toBe(2);
  });

  it("保存できた後に移れない時は、直しと描き直しを受け付けない", async () => {
    const { router } = await ready();
    vi.spyOn(router, "navigate").mockRejectedValueOnce(new Error("移れない"));
    press(talk);
    await screen.findByRole("button", { name: "もう一度" });
    type(FEEDBACK);
    // 受け付けると画面は変わるのに保存されず、移り直した先は直す前の子になる
    expect(button("送信")).toBeDisabled();
    expect(button("描き直す")).toBeDisabled();
    expect(button(/^もっと/)).toBeDisabled();
  });

  it("保存を待つ間に別の画面へ移ったら、会話へ連れ戻さない", async () => {
    const save = deferred();
    const onFinished = vi.fn();
    const { router, unmount } = await open({ save: save.reply }, { onFinished });
    await screen.findByRole("button", { name: "描き直す" });
    press(talk);
    const navigate = vi.spyOn(router, "navigate");
    unmount();
    await act(async () => save.resolve(Response.json({ id: "c1", revision: 1 }, { status: 201 })));
    await waitFor(() => expect(onFinished).toHaveBeenCalledTimes(1));
    expect(navigate).not.toHaveBeenCalled();
  });

  it("ことばで直している間は、やり直しの「もう一度」を押せない", async () => {
    let attempt = 0;
    const { fetchMock } = await ready({
      revise: () => {
        attempt += 1;
        return attempt === 1 ? Response.json({}, { status: 500 }) : new Promise<Response>(() => {});
      },
    });
    redo();
    await screen.findByText("キャラをつくり直せませんでした。");
    type(FEEDBACK);
    press("送信");
    expect(button("もう一度")).toBeDisabled();
    press("もう一度");
    expect(calls(fetchMock, "/api/characters/draft")).toHaveLength(3);
  });

  it("やり直している間は、直しの「もう一度」を押せない", async () => {
    let attempt = 0;
    await ready({
      revise: () => {
        attempt += 1;
        return attempt === 1 ? Response.json({}, { status: 500 }) : new Promise<Response>(() => {});
      },
    });
    type(FEEDBACK);
    press("送信");
    await screen.findByText("キャラを直せませんでした。");
    redo();
    expect(button("もう一度")).toBeDisabled();
  });

  it("保存している間は、顔の「もう一度」を押せない", async () => {
    await open({ face: failed(500), save: pending });
    await screen.findByText("顔を描けませんでした。");
    press(talk);
    expect(button("もう一度")).toBeDisabled();
  });

  it("顔を送っている間は「…」を押せない", async () => {
    let uploads = 0;
    await ready({
      face: () => {
        uploads += 1;
        return uploads === 1 ? Response.json({ avatarRef: FACE }) : new Promise<Response>(() => {});
      },
    });
    vi.stubGlobal("URL", Object.assign(URL, { createObjectURL: () => "blob:x" }));
    pickFile();
    await screen.findByText("顔を送っています");
    expect(button(/^もっと/)).toBeDisabled();
  });

  it("別のタブが書いた下書きは、直しの後も削除でも触らない", async () => {
    const onDiscard = vi.fn();
    const fetched = stubApi(
      routes({ revise: () => Response.json({ draft: { ...DRAFT, tagline: "花屋の店員" } }) }),
    );
    await renderAt(
      <CreateResultFlow
        ownerUserId="local"
        input={{ keywords: "" }}
        onBack={vi.fn()}
        onDiscard={onDiscard}
      />,
      "/characters/wizard",
      ["/characters/new"],
    );
    await screen.findByRole("button", { name: "描き直す" });
    localStorage.setItem(draftKey(), OTHER);
    type(FEEDBACK);
    press("送信");
    await screen.findByText("別の画面に、つくりかけがあります。");
    expect(localStorage.getItem(draftKey())).toBe(OTHER);
    press(/^もっと/);
    press("つくりかけを削除");
    press("削除する");
    expect(localStorage.getItem(draftKey())).toBe(OTHER);
    expect(onDiscard).toHaveBeenCalledTimes(1);
    expect(fetched).toBeTruthy();
  });

  it("別のタブの下書きは、細かく編集で書き換えず、置き換えを選ぶと書く", async () => {
    const onFinished = vi.fn();
    const { router } = await open({}, { onFinished });
    await screen.findByRole("button", { name: "描き直す" });
    localStorage.setItem(draftKey(), OTHER);
    press(/^もっと/);
    press("細かく編集");
    await screen.findByText("別の画面に、つくりかけがあります。");
    expect(localStorage.getItem(draftKey())).toBe(OTHER);
    expect(router.state.location.pathname).toBe("/characters/wizard");
    expect(onFinished).not.toHaveBeenCalled();
    press("この子で置き換える");
    // 押しただけでは消さず、消える事を確かめる
    expect(screen.getByText(/前のつくりかけは消えます。\s*元に戻せません。/)).toBeTruthy();
    expect(localStorage.getItem(draftKey())).toBe(OTHER);
    press("やめる");
    expect(localStorage.getItem(draftKey())).toBe(OTHER);
    press("この子で置き換える");
    press("置き換える");
    expect(readCharacterDraft(draftKey())?.content.name).toBe("さくら");
  });

  it("置き換えの確かめに消える子の名前を出し、その後に書き換わった物は消さない", async () => {
    await open();
    await screen.findByRole("button", { name: "描き直す" });
    const other = (name: string) =>
      JSON.stringify({
        schemaVersion: 1,
        expectedRevision: 0,
        content: { ...EMPTY_CHARACTER_CONTENT, name },
      });
    localStorage.setItem(draftKey(), other("みお"));
    press(/^もっと/);
    press("細かく編集");
    await screen.findByText("別の画面に、つくりかけがあります。");
    press("この子で置き換える");
    expect(screen.getByText(/「みお」のつくりかけは消えます。\s*元に戻せません。/)).toBeTruthy();
    localStorage.setItem(draftKey(), other("あおい"));
    press("置き換える");
    expect(readCharacterDraft(draftKey())?.content.name).toBe("あおい");
  });

  it("細かく編集のつくりかけは、タグを落とさない形で書く", async () => {
    await open();
    await screen.findByRole("button", { name: "描き直す" });
    press(/^もっと/);
    press("細かく編集");
    const stored = readCharacterDraft(draftKey());
    expect(stored?.content.tags).toEqual(DRAFT.tags);
    expect(stored).not.toHaveProperty("tagsText");
  });

  it("別のタブの下書きは、保存しても消さない", async () => {
    const { router } = await ready();
    localStorage.setItem(draftKey(), OTHER);
    press(talk);
    await waitFor(() => expect(router.state.location.pathname).toBe("/chat/c1"));
    expect(localStorage.getItem(draftKey())).toBe(OTHER);
  });

  it("細かく編集へ移る時は、入力を片付ける知らせを出す", async () => {
    const onFinished = vi.fn();
    const { router } = await open({}, { onFinished });
    await screen.findByRole("button", { name: "描き直す" });
    press(/^もっと/);
    press("細かく編集");
    await waitFor(() => expect(router.state.location.pathname).toBe("/characters/new"));
    expect(onFinished).toHaveBeenCalledTimes(1);
  });
});

const created = () => Response.json({ id: "c1", revision: 1 }, { status: 201 });
const alreadyCreated = () =>
  Response.json(
    { code: "already_created", message: "この子はすでに作られています。" },
    { status: 409 },
  );
const avatarMissing = () =>
  Response.json(
    {
      code: "avatar_missing",
      message: "選んだ顔の画像が見つかりません。画像を選び直してください。",
    },
    { status: 409 },
  );
// 1 回目から順に返し、尽きたら作れたことにする
const inOrder = (...replies: (() => Response | Promise<Response>)[]) => {
  let count = 0;
  return () => (replies[count++] ?? created)();
};
const keyOf = (call: Call | undefined) => JSON.stringify(call?.[1]?.headers);
const field = () => screen.getByLabelText("気になる所を、ことばで直す");

describe("同じ子がすでに作られていた時", () => {
  const taken = async (...after: (() => Response | Promise<Response>)[]) => {
    const fetched = stubApi(routes({ save: inOrder(alreadyCreated, ...after) }));
    const view = await renderAt(
      <CreateResultFlow
        ownerUserId="local"
        input={{ keywords: "" }}
        onBack={vi.fn()}
        onDiscard={vi.fn()}
      />,
      "/characters/wizard",
      ["/chat/$id", "/characters/$id"],
    );
    await screen.findByRole("button", { name: "描き直す" });
    const createId = readCharacterDraft(draftKey())?.createId ?? "";
    press(talk);
    await screen.findByText("この子はすでに作られています。");
    return { fetched, createId, ...view };
  };

  it("文と 2 つの操作を出し、下の帯のボタンは 1 つにする", async () => {
    await taken();
    expect(button("作られた子を開く")).toBeTruthy();
    expect(button("新しい子として保存")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "もう一度" })).toBeNull();
    expect(screen.queryByRole("button", { name: "始まり方を選んで話す" })).toBeNull();
    expect(screen.getByRole("heading", { name: "さくら" })).toBeTruthy();
  });

  it("作られた子を開くと、その子へ移り、つくりかけは残す", async () => {
    const { router, createId } = await taken();
    press("作られた子を開く");
    await waitFor(() => expect(router.state.location.pathname).toBe(`/characters/${createId}`));
    expect(readCharacterDraft(draftKey())?.content.name).toBe("さくら");
  });

  it("新しい子として保存は作成 ID を作り直し、中身は同じで送る", async () => {
    const { fetched, createId, router } = await taken(failed(503));
    press("新しい子として保存");
    await screen.findByText("キャラを保存できませんでした。");
    const next = readCharacterDraft(draftKey())?.createId;
    expect(next).toBeTruthy();
    expect(next).not.toBe(createId);
    // 応答を失った後の送り直しは、作り直した ID のまま
    press("もう一度");
    await waitFor(() => expect(router.state.location.pathname).toBe("/chat/c1"));
    const sent = calls(fetched, "/api/characters");
    expect(keyOf(sent[1])).toContain(next);
    expect(keyOf(sent[2])).toContain(next);
    expect(bodyOf(sent[1])).toBe(bodyOf(sent[0]));
  });
});

describe("保存先が断った時の直し方", () => {
  it("顔が見つからない後の「もう一度」は、顔なしで送る", async () => {
    const { fetchMock, router } = await ready({ save: inOrder(avatarMissing) });
    press(talk);
    await screen.findByText("キャラを保存できませんでした。");
    press("もう一度");
    await waitFor(() => expect(router.state.location.pathname).toBe("/chat/c1"));
    const sent = calls(fetchMock, "/api/characters");
    expect(bodyOf(sent[0])).toContain(FACE);
    expect(bodyOf(sent[1])).toContain('"avatarRef":null');
  });

  it("先に取り込んだ画像が無かった時は、やり直しても戻さない", async () => {
    const { fetchMock } = await open({ save: inOrder(avatarMissing) }, { avatarRef: FACE });
    await screen.findByRole("button", { name: talk });
    press(talk);
    await screen.findByText("キャラを保存できませんでした。");
    redo();
    await waitFor(() => expect(button("もう一度")).toBeEnabled());
    press("もう一度");
    await waitFor(() => expect(calls(fetchMock, "/api/characters")).toHaveLength(2));
    expect(bodyOf(calls(fetchMock, "/api/characters")[1])).toContain('"avatarRef":null');
  });

  it("422 の理由を保存の失敗の札に出す", async () => {
    await ready({ save: () => Response.json({ message: "断った理由" }, { status: 422 }) });
    press(talk);
    await screen.findByText("キャラを保存できませんでした。");
    expect(screen.getByRole("alert").textContent).toContain("断った理由");
  });
});

describe("ことばで直す欄と顔の送り直し", () => {
  it("Enter で送り、Shift+Enter と変換中の Enter では送らない", async () => {
    const { fetchMock } = await ready();
    const drafts = () => calls(fetchMock, "/api/characters/draft");
    type(FEEDBACK);
    expect(fireEvent.keyDown(field(), { key: "Enter", shiftKey: true })).toBe(true);
    expect(fireEvent.keyDown(field(), { key: "Enter", isComposing: true })).toBe(true);
    expect(fireEvent.keyDown(field(), { key: "Enter", keyCode: 229 })).toBe(true);
    expect(drafts()).toHaveLength(1);
    expect(fireEvent.keyDown(field(), { key: "Enter" })).toBe(false);
    await waitFor(() => expect(drafts()).toHaveLength(2));
  });

  it("送れない間の Enter は改行のままにする", async () => {
    await ready();
    expect(fireEvent.keyDown(field(), { key: "Enter" })).toBe(true);
    type("あ".repeat(501));
    expect(fireEvent.keyDown(field(), { key: "Enter" })).toBe(true);
  });

  it("欄は中身の高さに合わせ、180px で止める", async () => {
    await ready();
    const height = vi.spyOn(HTMLTextAreaElement.prototype, "scrollHeight", "get");
    height.mockReturnValue(96);
    type("2 行");
    expect(field().style.height).toBe("96px");
    height.mockReturnValue(400);
    type("とても長い");
    expect(field().style.height).toBe("180px");
    height.mockRestore();
  });

  it("顔を送れなかった札から、画像を選び直せる", async () => {
    await ready({ face: inOrder(() => Response.json({ avatarRef: FACE }), failed(500)) });
    vi.stubGlobal("URL", Object.assign(URL, { createObjectURL: () => "blob:x" }));
    pickFile();
    await screen.findByRole("button", { name: "画像を選び直す" });
    const opened = vi.spyOn(HTMLInputElement.prototype, "click");
    press("画像を選び直す");
    expect(opened).toHaveBeenCalledTimes(1);
    opened.mockRestore();
  });
});
