import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { composeWizardFields, CreateWizard } from "./create-wizard";

const navigate = vi.hoisted(() => vi.fn());
vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => navigate,
}));

afterEach(() => {
  cleanup();
  localStorage.clear();
  navigate.mockReset();
  vi.unstubAllGlobals();
});

const wizardKey = (owner: string) => `v2-create-wizard-draft:${encodeURIComponent(owner)}`;

describe("CreateWizard 1 段め", () => {
  it("態度・仕事・性格・体型の選択肢が板どおり並ぶ", () => {
    render(<CreateWizard ownerUserId="u" />);
    for (const chip of ["甘々", "ツンデレ", "そっけない", "強気", "受け身"]) {
      expect(screen.getByRole("button", { name: chip })).toBeTruthy();
    }
    for (const chip of ["会社員", "お店の人", "医療の仕事", "自由業"]) {
      expect(screen.getByRole("button", { name: chip })).toBeTruthy();
    }
    for (const chip of ["落ち着いた", "明るい", "物静か", "聞き上手", "世話好き", "マイペース"]) {
      expect(screen.getByRole("button", { name: chip })).toBeTruthy();
    }
    for (const chip of ["背が高い", "小柄", "すらりとした", "がっしり"]) {
      expect(screen.getByRole("button", { name: chip })).toBeTruthy();
    }
    expect(screen.getByPlaceholderText("例: 眼鏡、関西弁、ほくろ")).toBeTruthy();
  });

  it("性格はいくつでも選べ、態度は 1 つだけ選べる", () => {
    render(<CreateWizard ownerUserId="u" />);
    fireEvent.click(screen.getByRole("button", { name: "明るい" }));
    fireEvent.click(screen.getByRole("button", { name: "聞き上手" }));
    expect(screen.getByRole("button", { name: "明るい" }).getAttribute("aria-pressed")).toBe(
      "true",
    );
    expect(screen.getByRole("button", { name: "聞き上手" }).getAttribute("aria-pressed")).toBe(
      "true",
    );
    fireEvent.click(screen.getByRole("button", { name: "甘々" }));
    fireEvent.click(screen.getByRole("button", { name: "強気" }));
    expect(screen.getByRole("button", { name: "甘々" }).getAttribute("aria-pressed")).toBe("false");
    expect(screen.getByRole("button", { name: "強気" }).getAttribute("aria-pressed")).toBe("true");
  });

  it("つぎへで 2 段めへ進み、入力は端末に残る", () => {
    render(<CreateWizard ownerUserId="u" />);
    fireEvent.click(screen.getByRole("button", { name: "ツンデレ" }));
    fireEvent.click(screen.getByRole("button", { name: "つぎへ" }));
    expect(screen.getByRole("heading", { name: "始まり方" })).toBeTruthy();
    expect(screen.getByText("2 / 2")).toBeTruthy();
    const stored = localStorage.getItem(wizardKey("u"));
    expect(stored).toBeTruthy();
    expect(JSON.parse(stored ?? "{}").attitude).toBe("ツンデレ");
  });
});

describe("CreateWizard 2 段め", () => {
  const toStageTwo = () => {
    render(<CreateWizard ownerUserId="u" />);
    fireEvent.click(screen.getByRole("button", { name: "つぎへ" }));
  };

  it("始まり方の選択肢と顔の選び方が板どおり並ぶ", () => {
    toStageTwo();
    for (const chip of ["カフェで隣に座った", "偶然の再会", "深夜のコンビニ"]) {
      expect(screen.getByRole("button", { name: chip })).toBeTruthy();
    }
    expect(screen.getByRole("button", { name: "描いてもらう" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "自分の画像を使う" })).toBeTruthy();
    expect(screen.getByText("書かなくても大丈夫です。")).toBeTruthy();
    expect(
      screen.getByText("できあがりに合わせて顔を描きます。あとから何度でも替えられます。"),
    ).toBeTruthy();
  });

  it("こだわりが 1,000 文字を超えると案内が出てつくるを押せない", () => {
    toStageTwo();
    const detail = screen.getByLabelText("こだわり");
    fireEvent.change(detail, { target: { value: "あ".repeat(1001) } });
    expect(screen.getByText(/こだわりは 1,000 文字までです/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "つくる" })).toBeDisabled();
  });

  it("つくるで選んだ物が下書きの要求へ組み立てられる", () => {
    const fetchMock = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(
      () => new Promise<Response>(() => {}),
    );
    vi.stubGlobal("fetch", fetchMock);
    render(<CreateWizard ownerUserId="u" />);
    fireEvent.click(screen.getByRole("button", { name: "ツンデレ" }));
    fireEvent.click(screen.getByRole("button", { name: "お店の人" }));
    fireEvent.click(screen.getByRole("button", { name: "明るい" }));
    fireEvent.click(screen.getByRole("button", { name: "小柄" }));
    fireEvent.click(screen.getByRole("button", { name: "つぎへ" }));
    fireEvent.click(screen.getByRole("button", { name: "カフェで隣に座った" }));
    fireEvent.change(screen.getByLabelText("こだわり"), {
      target: { value: "仕事中はていねい。" },
    });
    fireEvent.click(screen.getByRole("button", { name: "つくる" }));
    expect(JSON.parse(String(fetchMock.mock.calls[0]?.[1].body))).toEqual({
      keywords: "お店の人、明るい、ツンデレ、小柄",
      base: {
        personality: "お店の人をしている。明るいな性格。接し方はツンデレ",
        appearance: "小柄",
        speechStyle: "仕事中はていねい。",
        prologue: "カフェで隣に座った。",
      },
      stream: true,
    });
  });

  it("「自分の画像を使う」を選ぶと画像を選ぶ導線が出る", () => {
    toStageTwo();
    expect(screen.queryByRole("button", { name: "画像を選ぶ" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "自分の画像を使う" }));
    expect(screen.getByRole("button", { name: "画像を選ぶ" })).toBeTruthy();
    expect(screen.getByText("顔がはっきり写った画像が向いています。")).toBeTruthy();
  });
});

describe("CreateWizard 顔：画像を選んだあと", () => {
  const avatarRef = "local/00000000-0000-4000-8000-000000000001.png";
  const uploaded = () => Response.json({ avatarRef });
  const pickFace = () => {
    vi.stubGlobal(
      "URL",
      Object.assign(URL, { createObjectURL: () => "blob:face", revokeObjectURL: () => {} }),
    );
    const view = render(<CreateWizard ownerUserId="u" />);
    fireEvent.click(screen.getByRole("button", { name: "ツンデレ" }));
    fireEvent.click(screen.getByRole("button", { name: "つぎへ" }));
    fireEvent.click(screen.getByRole("button", { name: "自分の画像を使う" }));
    const fileInput = view.container.querySelector('input[type="file"]');
    if (!fileInput) throw new Error("ファイル入力がありません");
    fireEvent.change(fileInput, {
      target: { files: [new File(["face"], "face.png", { type: "image/png" })] },
    });
    return view;
  };
  const create = () => fireEvent.click(screen.getByRole("button", { name: "つくる" }));
  // 下書きの要求は返さず、できあがりへ渡る中身だけを見る
  const api = (avatar: () => Promise<Response> = async () => uploaded()) => {
    const fetchMock = vi.fn((url: string) =>
      url === "/api/characters/draft" ? new Promise<Response>(() => {}) : avatar(),
    );
    vi.stubGlobal("fetch", fetchMock);
    return fetchMock;
  };
  const draftBody = (fetchMock: ReturnType<typeof api>): unknown => {
    const call = fetchMock.mock.calls.find((args) => args[0] === "/api/characters/draft");
    const init: unknown = call ? Reflect.get(call, "1") : null;
    return init && typeof init === "object" && "body" in init
      ? JSON.parse(String(init.body))
      : null;
  };
  const generating = () => screen.findByRole("heading", { name: "つくっています" });

  it("つくるで画像を取り込み、できあがりの画面へ進む", async () => {
    const fetchMock = api();
    pickFace();
    create();
    await generating();
    expect(fetchMock).toHaveBeenCalledWith("/api/characters/new/avatar", expect.anything());
    expect(draftBody(fetchMock)).toMatchObject({
      keywords: "ツンデレ",
      base: { personality: "接し方はツンデレ" },
    });
    // 保存できるまで、入れた内容は端末に残す
    expect(localStorage.getItem(wizardKey("u"))).toContain("ツンデレ");
  });

  it("止めると入力の画面へ戻り、内容は残っている", async () => {
    api();
    pickFace();
    create();
    await generating();
    fireEvent.click(screen.getByRole("button", { name: "止める" }));
    expect(screen.getByText("この画像を顔にします")).toBeTruthy();
  });

  it("送っている間は二重に送らず、入力と削除を止める", () => {
    const fetchMock = vi.fn(() => new Promise<Response>(() => {}));
    vi.stubGlobal("fetch", fetchMock);
    pickFace();
    create();
    create();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("status").textContent).toBe("顔を送っています");
    expect(screen.getByRole("button", { name: "つくる" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "替える" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "もっと（つくりかけを削除）" })).toBeDisabled();
  });

  it("送れなかった時は理由を出して残り、もう一度で続けられる", async () => {
    api(vi.fn(async () => uploaded()).mockRejectedValueOnce(new TypeError("offline")));
    pickFace();
    create();
    expect((await screen.findByRole("alert")).textContent).toBe(
      "顔を送れませんでした。接続を確認して、もう一度試してください。",
    );
    expect(screen.queryByRole("heading", { name: "つくっています" })).toBeNull();
    expect(localStorage.getItem(wizardKey("u"))).toContain("ツンデレ");
    expect(screen.getByText("この画像を顔にします")).toBeTruthy();
    create();
    await generating();
  });

  it("送れなかった後に描いてもらうへ替えると、画像なしで進める", async () => {
    const fetchMock = api(() => Promise.reject(new TypeError("offline")));
    pickFace();
    create();
    await screen.findByRole("alert");
    fireEvent.click(screen.getByRole("button", { name: "描いてもらう" }));
    expect(screen.queryByRole("alert")).toBeNull();
    create();
    await generating();
    // 画像は送り直さない。顔は下書きが届いてから描く
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      "/api/characters/new/avatar",
      "/api/characters/draft",
    ]);
  });

  it("送っている途中で画面を離れたら、後から届いた応答で移らない", async () => {
    let respond: (response: Response) => void = () => {};
    const response = new Promise<Response>((resolve) => {
      respond = resolve;
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(() => response),
    );
    const view = pickFace();
    create();
    view.unmount();
    respond(uploaded());
    await new Promise((resolve) => setTimeout(resolve, 0));
    // 画面を離れた後の応答では、つくり始めない
    expect(screen.queryByRole("heading", { name: "つくっています" })).toBeNull();
    expect(localStorage.getItem(wizardKey("u"))).toContain("ツンデレ");
  });
});

describe("CreateWizard つくりかけの削除", () => {
  it("「…」でメニューが開き、削除の確かめへ進む", () => {
    render(<CreateWizard ownerUserId="u" />);
    fireEvent.click(screen.getByRole("button", { name: "もっと（つくりかけを削除）" }));
    expect(screen.getByText("戻るだけなら、つくりかけは残ります。")).toBeTruthy();
    fireEvent.click(screen.getByRole("menuitem", { name: "つくりかけを削除" }));
    expect(screen.getByText("つくりかけを削除しますか？")).toBeTruthy();
    expect(screen.getByText("ここまでに入れた内容が消えます。元に戻せません。")).toBeTruthy();
  });

  it("削除するで入力と端末の下書きが消え 1 段めへ戻る", () => {
    render(<CreateWizard ownerUserId="u" />);
    fireEvent.click(screen.getByRole("button", { name: "ツンデレ" }));
    fireEvent.click(screen.getByRole("button", { name: "つぎへ" }));
    fireEvent.click(screen.getByRole("button", { name: "もっと（つくりかけを削除）" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "つくりかけを削除" }));
    fireEvent.click(screen.getByRole("button", { name: "削除する" }));
    expect(JSON.parse(localStorage.getItem(wizardKey("u")) ?? "{}").attitude ?? null).toBeNull();
    expect(screen.getByText("1 / 2")).toBeTruthy();
  });

  it("やめるで入力が残る", () => {
    render(<CreateWizard ownerUserId="u" />);
    fireEvent.click(screen.getByRole("button", { name: "ツンデレ" }));
    fireEvent.click(screen.getByRole("button", { name: "もっと（つくりかけを削除）" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "つくりかけを削除" }));
    fireEvent.click(screen.getByRole("button", { name: "やめる" }));
    expect(screen.getByRole("button", { name: "ツンデレ" }).getAttribute("aria-pressed")).toBe(
      "true",
    );
  });
});

describe("composeWizardFields", () => {
  it("自由に書く始まり方は選択より優先する", () => {
    const fields = composeWizardFields({
      attitude: "甘々",
      job: "会社員",
      personalities: ["明るい"],
      bodyType: null,
      extra: "",
      beginning: "偶然の再会",
      beginningFree: "雨の駅で傘を貸した",
      detail: "",
      faceChoice: "generate",
    });
    expect(fields.prologue).toContain("雨の駅で傘を貸した");
    expect(fields.prologue).not.toContain("偶然の再会");
  });

  it("未選択なら対応する欄は空のまま", () => {
    const fields = composeWizardFields({
      attitude: null,
      job: null,
      personalities: [],
      bodyType: null,
      extra: "",
      beginning: null,
      beginningFree: "",
      detail: "",
      faceChoice: "generate",
    });
    expect(fields.personality).toBe("");
    expect(fields.appearance).toBe("");
    expect(fields.prologue).toBe("");
    expect(fields.speechStyle).toBe("");
  });
});

describe("CreateWizard できあがりからの削除", () => {
  it("選んだ内容も消えて、1 段めへ戻る", async () => {
    const line = (event: unknown) => `${JSON.stringify(event)}\n`;
    const draft = {
      name: "ハル",
      bio: "紹介",
      personality: "人格",
      speechStyle: "口調",
      greeting: "ひとこと",
    };
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) =>
        url === "/api/characters/draft"
          ? new Response(line({ type: "done", draft }))
          : new Response(null, { status: 500 }),
      ),
    );
    render(<CreateWizard ownerUserId="u" />);
    fireEvent.click(screen.getByRole("button", { name: "ツンデレ" }));
    fireEvent.click(screen.getByRole("button", { name: "つぎへ" }));
    fireEvent.click(screen.getByRole("button", { name: "つくる" }));
    fireEvent.click(await screen.findByRole("button", { name: /^もっと（自分の画像/ }));
    fireEvent.click(screen.getByRole("button", { name: "つくりかけを削除" }));
    fireEvent.click(screen.getByRole("button", { name: "削除する" }));
    expect(screen.getByRole("button", { name: "ツンデレ" }).getAttribute("aria-pressed")).toBe(
      "false",
    );
    expect(localStorage.getItem(wizardKey("u"))).not.toContain("ツンデレ");
  });
});
