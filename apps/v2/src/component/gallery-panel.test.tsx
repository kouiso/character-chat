import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { currentToast } from "../lib/toast";
import { GalleryPanel } from "./gallery-panel";

const IMAGES = [
  {
    messageId: "m2",
    imageUrl: "/api/media/m2",
    generationId: "g2",
    groupId: null,
    panelIndex: null,
    mediaKind: "image" as const,
    turn: 4,
    createdAt: 200,
  },
  {
    messageId: "m1",
    imageUrl: "/api/media/m1",
    generationId: "g1",
    groupId: null,
    panelIndex: null,
    mediaKind: "image" as const,
    turn: 2,
    createdAt: 100,
  },
];

// RIT-189 の4コマ束。panelIndex 0-3 で1コマ（2）だけ欠けてる状態。
const COMIC_IMAGES = [3, 1, 0].map((panelIndex) => ({
  messageId: `c${panelIndex}`,
  imageUrl: `/api/media/c${panelIndex}`,
  generationId: `gen-c${panelIndex}`,
  groupId: "grp-1",
  panelIndex,
  mediaKind: "image" as const,
  turn: 10 + panelIndex,
  createdAt: 300 + panelIndex,
}));

// RIT-190 の動画エントリ。
const VIDEO_IMAGE = {
  messageId: "v1",
  imageUrl: "/api/media/v1",
  generationId: "gen-v1",
  groupId: null,
  panelIndex: null,
  mediaKind: "video" as const,
  turn: 20,
  createdAt: 400,
};

const galleryResponse = () => Response.json({ images: IMAGES }, { status: 200 });

const renderPanel = (props?: { onJumpToMessage?: (url: string) => void; onChanged?: () => void }) =>
  render(
    <GalleryPanel
      characterId="char"
      characterName="さくら"
      getConversationId={() => "conv"}
      onJumpToMessage={props?.onJumpToMessage ?? vi.fn()}
      onChanged={props?.onChanged ?? vi.fn()}
    />,
  );

describe("画像履歴ギャラリー", () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("「画像履歴」で開き、新しい順の一覧を GET で読んで出す", async () => {
    const fetchMock = vi.fn(async () => galleryResponse());
    vi.stubGlobal("fetch", fetchMock);
    renderPanel();

    fireEvent.click(screen.getByRole("button", { name: "画像履歴" }));

    expect(await screen.findByRole("button", { name: "ターン4の画像を開く" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "ターン2の画像を開く" })).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining("/api/chat/char/images?conversationId=conv"),
      expect.anything(),
    );
  });

  it("画像が無ければ案内を出す", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({ images: [] })),
    );
    renderPanel();

    fireEvent.click(screen.getByRole("button", { name: "画像履歴" }));

    expect(await screen.findByText(/まだありません/)).toBeInTheDocument();
  });

  it("サムネイルを押すと画像を開き、閉じられる", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => galleryResponse()),
    );
    renderPanel();

    fireEvent.click(screen.getByRole("button", { name: "画像履歴" }));
    fireEvent.click(await screen.findByRole("button", { name: "ターン4の画像を開く" }));

    expect(await screen.findByRole("dialog", { name: "画像プレビュー" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "閉じる" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("「会話へ」で該当メッセージへ戻る指示が親へ届く", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => galleryResponse()),
    );
    const onJumpToMessage = vi.fn();
    renderPanel({ onJumpToMessage });

    fireEvent.click(screen.getByRole("button", { name: "画像履歴" }));
    const jumpButtons = await screen.findAllByRole("button", { name: "会話へ" });
    fireEvent.click(jumpButtons[0]);

    expect(onJumpToMessage).toHaveBeenCalledWith("/api/media/m2", 4);
  });

  it("画像: 確かめのシートで削除すると DELETE が飛び、知らせを出して一覧から消える", async () => {
    let removed = false;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === "DELETE") {
        removed = true;
        return Response.json({ deleted: true }, { status: 200 });
      }
      if (String(input).endsWith("/conversations")) {
        return Response.json({ conversations: [{ id: "conv", name: "朝の散歩", updatedAt: 1 }] });
      }
      return Response.json({ images: removed ? [IMAGES[0]] : IMAGES }, { status: 200 });
    });
    vi.stubGlobal("fetch", fetchMock);
    const onChanged = vi.fn();
    renderPanel({ onChanged });

    fireEvent.click(screen.getByRole("button", { name: "画像履歴" }));
    const deleteButtons = await screen.findAllByRole("button", { name: "削除" });
    fireEvent.click(deleteButtons[1]);
    const sheet = screen.getByRole("alertdialog", { name: "この画像を削除しますか？" });
    expect(sheet.textContent).toContain("アルバムと会話の両方から消えます。元に戻せません。");
    expect(sheet.textContent).toContain("さくら");
    await waitFor(() => expect(sheet.textContent).toContain("朝の散歩 ・ "));
    fireEvent.click(screen.getByRole("button", { name: "削除する" }));

    await waitFor(() => {
      const call = fetchMock.mock.calls.find(([, init]) => init?.method === "DELETE");
      expect(String(call?.[0])).toContain("messageId=m1");
      expect(String(call?.[0])).toContain("conversationId=conv");
    });
    await waitFor(() => {
      expect(screen.queryByRole("button", { name: "ターン2の画像を開く" })).not.toBeInTheDocument();
    });
    expect(currentToast()?.text).toBe("画像を削除しました");
    expect(onChanged).toHaveBeenCalled();
  });

  it("「4コマにする」で POST comic が飛び、生成後に一覧を読み直す", async () => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(_input);
      if (url.endsWith("/comic") && init?.method === "POST") {
        return Response.json(
          {
            groupId: "grp-1",
            panelCount: 4,
            panels: [0, 1, 2, 3].map((panelIndex) => ({
              panelIndex,
              ok: true,
              messageId: `c${panelIndex}`,
              imageUrl: `/api/media/c${panelIndex}`,
              generationId: `gen-c${panelIndex}`,
            })),
          },
          { status: 200 },
        );
      }
      return Response.json({ images: [] }, { status: 200 });
    });
    vi.stubGlobal("fetch", fetchMock);
    const onChanged = vi.fn();
    renderPanel({ onChanged });

    fireEvent.click(screen.getByRole("button", { name: "画像履歴" }));
    fireEvent.click(await screen.findByRole("button", { name: "4コマにする" }));

    await waitFor(() => {
      const call = fetchMock.mock.calls.find(
        ([input, init]) => String(input).endsWith("/comic") && init?.method === "POST",
      );
      expect(call).toBeTruthy();
      expect(JSON.parse(String(call?.[1]?.body))).toEqual({ conversationId: "conv" });
    });
    expect(onChanged).toHaveBeenCalled();
  });

  it("同じ groupId のコマは束ねて出し、欠けたコマは生成ボタンになる", async () => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(_input);
      if (url.endsWith("/comic") && init?.method === "POST") {
        return Response.json(
          {
            groupId: "grp-1",
            panelCount: 1,
            panels: [
              {
                panelIndex: 2,
                ok: true,
                messageId: "c2",
                imageUrl: "/api/media/c2",
                generationId: "gen-c2",
              },
            ],
          },
          { status: 200 },
        );
      }
      return Response.json({ images: COMIC_IMAGES }, { status: 200 });
    });
    vi.stubGlobal("fetch", fetchMock);
    renderPanel();

    fireEvent.click(screen.getByRole("button", { name: "画像履歴" }));

    // panelIndex 順に並ぶ（欠けた2番だけプレースホルダ）。
    expect(await screen.findByRole("button", { name: "4コマ 1枚目を開く" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "4コマ 2枚目を開く" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "4コマ 4枚目を開く" })).toBeInTheDocument();
    const missing = screen.getByRole("button", { name: "3枚目を生成し直す" });
    // 欠けたコマの枠は本来の位置（3枚目）を占める。末尾へ寄せると起承転結が崩れる。
    expect(
      missing.compareDocumentPosition(screen.getByRole("button", { name: "4コマ 4枚目を開く" })) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    fireEvent.click(missing);

    await waitFor(() => {
      const call = fetchMock.mock.calls.find(
        ([input, init]) => String(input).endsWith("/comic") && init?.method === "POST",
      );
      expect(JSON.parse(String(call?.[1]?.body))).toEqual({
        conversationId: "conv",
        groupId: "grp-1",
        panelIndex: 2,
      });
    });
  });

  it("動画エントリは <video> で出し「動画にする」を出さん", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({ images: [VIDEO_IMAGE] })),
    );
    renderPanel();

    fireEvent.click(screen.getByRole("button", { name: "画像履歴" }));

    expect(await screen.findByRole("button", { name: "ターン20の動画を開く" })).toBeInTheDocument();
    expect(document.querySelector("video.v2-gallery-video")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "動画にする" })).not.toBeInTheDocument();
  });

  it("画像の「動画にする」は POST→ポーリング→一覧読み直しの順で動く", async () => {
    let polled = 0;
    const calls: { url: string; method?: string; body?: string }[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        calls.push({ url, method: init?.method, body: String(init?.body ?? "") });
        if (url.endsWith("/video") && init?.method === "POST") {
          return Response.json({ generationId: "gen-9", status: "processing" });
        }
        if (url.includes("/video?")) {
          polled += 1;
          return Response.json(
            polled < 2
              ? { generationId: "gen-9", status: "processing" }
              : {
                  generationId: "gen-9",
                  status: "ok",
                  messageId: "mv-1",
                  videoUrl: "/api/media/mv-1",
                },
          );
        }
        return Response.json({ images: [...IMAGES, VIDEO_IMAGE] });
      }),
    );
    renderPanel();

    fireEvent.click(screen.getByRole("button", { name: "画像履歴" }));
    const button = (await screen.findAllByRole("button", { name: "動画にする" }))[0];
    fireEvent.click(button);

    // ポーリングは5秒間隔。2回目が来るまで待つので長めの猶予を取る。
    await waitFor(
      () => {
        const post = calls.find((call) => call.url.endsWith("/video") && call.method === "POST");
        expect(JSON.parse(post?.body ?? "")).toEqual({ conversationId: "conv", messageId: "m2" });
        expect(polled).toBeGreaterThanOrEqual(2);
      },
      { timeout: 15_000 },
    );
    // 完了後にギャラリーが読み直され、動画タイルが出る。
    await waitFor(
      () => {
        expect(document.querySelector("video.v2-gallery-video")).toBeInTheDocument();
      },
      { timeout: 10_000 },
    );
  }, 30_000);
});
