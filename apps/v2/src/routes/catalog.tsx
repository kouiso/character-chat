// 出会う（板 Meet・MeetList・MeetEmpty）: 会える子を 1 人ずつ送って選ぶか、
// 一覧（札・見たい子・名前さがし）からプロフィールへ。
// 公開カタログは一覧の「公開キャラ」で別に読み、板の札・言葉さがしへ
// API の tag・q・sort を載せる。いいね・コメント・贈与・フォークはこの画面では扱わない。
import { createFileRoute, getRouteApi } from "@tanstack/react-router";

import { MeetErrorState, MeetLoadingState, MeetScreen } from "../component/meet-screen";
import { listMeet } from "../server/meet";

const routeApi = getRouteApi("/catalog");

const MeetPage = () => {
  const items = routeApi.useLoaderData();
  return <MeetScreen items={items} />;
};

export const Route = createFileRoute("/catalog")({
  loader: () => listMeet(),
  pendingComponent: MeetLoadingState,
  errorComponent: MeetErrorState,
  component: MeetPage,
});
