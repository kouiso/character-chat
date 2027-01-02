// グループの顔。どの画面でも、残っている最初の子の頭文字を出し、全員削除なら人の図像と
// 「みんな削除されました」を出す（WORDING 10'）。
import { readFileSync } from "node:fs";
import path from "node:path";

import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";

import { Route as CreateRoute } from "../routes/create";
import { Route as GroupChatRoute } from "../routes/groups/$id";
import { Route as GroupsRoute } from "../routes/groups/index";
import { Route as HomeRoute } from "../routes/index";
import { encodeGroupEvent, type GroupEvent } from "../lib/group-event";
import { getGroupView } from "../server/groups";
import { HistoryRow } from "./history-row";

import type { AnyRootRoute, RouteComponent } from "@tanstack/react-router";

vi.mock("../server/characters", () => ({
  listCharacters: vi.fn(),
  listSavedConversations: vi.fn(),
}));
vi.mock("../server/settings", () => ({ getUserSettings: vi.fn(async () => null) }));
vi.mock("../server/groups", () => ({
  getGroupView: vi.fn(),
  listUserGroups: vi.fn(),
  listSavedGroups: vi.fn(),
}));
vi.mock("../server/clips", () => ({ listClips: vi.fn() }));
vi.mock("../server/stories", () => ({ listStories: vi.fn() }));
vi.mock("../server/character-editor-identity", () => ({ readCharacterEditorIdentity: vi.fn() }));

const characters = [{ id: "rei", name: "氷室 玲", avatar: null, tags: [] }];
const group = (id: string, title: string, memberIds: string[]) => ({
  id,
  title,
  memberIds,
  createdAt: 0,
  updatedAt: 0,
  lastMessage: "また来たよ",
  speakerCharacterId: null,
});
const groups = [
  group("gone", "放課後の 作戦会議", ["deleted"]),
  group("alive", "夜更かし の会", ["rei"]),
  group("first-gone", "朝の 集まり", ["deleted", "rei"]),
];

const listLink = (title: string) => `グループ ${title} を開く`;
// グループの一覧の行は、題の後ろに残っている顔ぶれを読み上げる
const rowLink = (title: string) => `${title}を開く あなたと 1 人 玲`;
const screens = [
  {
    screen: "グループの一覧",
    path: "/groups/",
    component: GroupsRoute.options.component,
    data: { characters, groups },
    label: rowLink,
    goneLabel: "放課後の 作戦会議を開く みんな削除されました",
    face: ".v2-make-face",
  },
  {
    screen: "つくる",
    path: "/create",
    component: CreateRoute.options.component,
    data: { ownerUserId: "owner", characters, stories: [], clips: [], groups },
    label: listLink,
    goneLabel: listLink("放課後の 作戦会議"),
    face: ".v2-make-face",
  },
  {
    screen: "ホーム",
    path: "/",
    component: HomeRoute.options.component,
    data: { characters, conversations: [], groups },
    label: (title: string) => `${title}との会話をつづきから話す`,
    goneLabel: "みんな削除されました「放課後の 作戦会議」を読み返す",
    face: ".v2-home-continuation-face",
  },
];

const mount = (path: string, component: RouteComponent) => {
  const root = createRootRoute();
  return (data: object) => {
    const route = createRoute({
      getParentRoute: (): AnyRootRoute => root,
      path,
      loader: () => data,
      component,
    });
    const router = createRouter({
      routeTree: root.addChildren([route]),
      history: createMemoryHistory({ initialEntries: [path] }),
    });
    render(<RouterProvider router={router} />);
  };
};

const expectGone = (link: HTMLElement, face: string) => {
  const circle = link.querySelector(face);
  expect(circle).toHaveClass("v2-gone-face");
  expect(circle?.querySelector("svg")).not.toBeNull();
  expect(circle).toHaveTextContent(/^$/);
  expect(link).toHaveTextContent("みんな削除されました");
  expect(link).toHaveAttribute("href", "/groups/gone");
};

describe("グループの顔", () => {
  afterEach(cleanup);

  // 「つくる」はグループを先頭の 2 件だけ出すので、全員削除の 1 件ともう 1 件ずつ描く
  const cases = screens.flatMap((target) =>
    groups.slice(1).map((other) => ({ ...target, other, title: other.title })),
  );

  it.each(cases)(
    "$screen: $title",
    async ({ path, component, data, label, goneLabel, face, other }) => {
      mount(path, component as RouteComponent)({ ...data, groups: [groups[0], other] });
      const linkOf = (name: string) => screen.findByRole("link", { name });

      expectGone(await linkOf(goneLabel), face);
      const link = await linkOf(label(other.title));
      expect(link.querySelector(face)).toHaveTextContent(/^玲$/);
      expect(link).not.toHaveTextContent("みんな削除されました");
    },
  );

  // 呼ぶ側の css を後に読んでも、図像の色は履歴と同じ控えめの色のまま
  it("図像の色は、顔の class の文字色に負けない", async () => {
    const style = document.createElement("style");
    style.textContent = ["gone-face.css", "make-screen.css"]
      .map((file) => readFileSync(path.join(import.meta.dirname, file), "utf8"))
      .join("\n");
    document.head.appendChild(style);
    onTestFinished(() => {
      style.remove();
    });
    const [, target] = screens;
    mount(target.path, target.component as RouteComponent)(target.data);
    const link = await screen.findByRole("link", { name: target.goneLabel });
    const circle = link.querySelector(target.face) as Element;
    expect(getComputedStyle(circle).color).toBe("var(--color-text-sub)");
  });

  it("履歴", async () => {
    mount("/history", () => (
      <HistoryRow
        item={{
          kind: "group",
          id: "gone",
          characterId: null,
          faces: [],
          names: "",
          title: "放課後の 作戦会議",
          storedTitle: "放課後の 作戦会議",
          updatedAt: 0,
          lastMessage: null,
        }}
        when="0:00"
        onMenu={() => {}}
      />
    ))({});
    expectGone(
      await screen.findByRole("link", {
        name: "みんな削除されました「放課後の 作戦会議」を読み返す",
      }),
      ".v2-history-face",
    );
  });
});

describe("削除した子の作品の行", () => {
  afterEach(cleanup);

  it("つくるのストーリーの行は、人の図像を出す", async () => {
    const story = {
      id: "s1",
      characterId: "deleted",
      characterName: null,
      title: "帰り道の缶コーヒー",
      chapterCount: 2,
      updatedAt: 0,
    };
    mount(
      "/create",
      CreateRoute.options.component as RouteComponent,
    )({
      ownerUserId: "owner",
      characters,
      stories: [story],
      clips: [],
      groups: [],
    });
    const link = await screen.findByRole("link", { name: `ストーリー ${story.title} を開く` });
    const circle = link.querySelector(".v2-make-face");
    expect(circle).toHaveClass("v2-gone-face");
    expect(circle).toHaveTextContent(/^$/);
  });
});

describe("削除した子がいる会話の画面", () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  const open = (members: { characterId: string; name: string }[]) => {
    vi.mocked(getGroupView).mockResolvedValue({
      group: {
        id: "g1",
        title: "放課後の 作戦会議",
        scene: "",
        userRole: "",
        lead: "auto",
        replyCount: 1,
        showInner: false,
      },
      members: members.map((member) => ({ ...member, avatar: null })),
      messages: [],
    });
    const root = createRootRoute();
    const route = createRoute({
      getParentRoute: (): AnyRootRoute => root,
      path: "/groups/$id",
      loader: async () => ({ view: await getGroupView({ data: "g1" }), handedness: "right" }),
      component: GroupChatRoute.options.component as RouteComponent,
    });
    // 会話の画面は戻り先とルートの引数を読むので、一覧も並べる
    const list = createRoute({
      getParentRoute: (): AnyRootRoute => root,
      path: "/groups",
      component: () => null,
    });
    const router = createRouter({
      routeTree: root.addChildren([route, list]),
      history: createMemoryHistory({ initialEntries: ["/groups/g1"] }),
    });
    render(<RouterProvider router={router} />);
  };

  it("全員削除の場は、顔ぶれと案内で伝えて入力欄を出さない", async () => {
    open([]);
    expect(await screen.findByText("みんな削除されたグループです。")).toBeInTheDocument();
    expect(screen.queryByRole("textbox")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "メニュー" }));
    expect(screen.getByText("みんな削除されました")).toBeInTheDocument();
  });

  it("顔ぶれに無い子の返事は「削除された子」と人の図像で出す", async () => {
    vi.stubGlobal(
      "fetch",
      async () =>
        new Response(
          [
            { type: "user", turn: 1 },
            { type: "reply", characterId: "internal-id", turn: 2, text: "ただいま" },
            { type: "done" },
          ]
            .map((event) => encodeGroupEvent(event as GroupEvent))
            .join(""),
        ),
    );
    open([{ characterId: "rei", name: "氷室 玲" }]);
    fireEvent.change(await screen.findByRole("textbox", { name: "メッセージ" }), {
      target: { value: "また来たよ" },
    });
    fireEvent.click(screen.getByRole("button", { name: "送信" }));
    const reply = (await screen.findByText("ただいま")).closest(".v2-group-talk-reply");
    expect(reply).toHaveTextContent(/^削除された子ただいま$/);
    expect(reply?.querySelector(".v2-gone-face svg")).not.toBeNull();
    expect(screen.queryByText("internal-id")).toBeNull();
  });
});
