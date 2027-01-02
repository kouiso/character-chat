// /catalog（出会う）: 会える子を 1 人ずつ送って選ぶか、
// 一覧（札・見たい子・名前さがし）からプロフィールへ。
// 公開カタログは一覧の「公開キャラ」で別に読み、板の札・言葉さがしへ
// API の tag・q・sort を載せる。いいね・コメント・フォークはこの画面では扱わない。
import { createFileRoute, getRouteApi } from "@tanstack/react-router";

import { MeetErrorState, MeetLoadingState, useMeetView } from "../component/meet-route-state";
import { MeetScreen } from "../component/meet-screen";
import { listMeet } from "../server/meet";

const routeApi = getRouteApi("/catalog");

const MeetPage = () => {
  const items = routeApi.useLoaderData();
  const [view, setView] = useMeetView();
  return <MeetScreen items={items} view={view} onView={setView} />;
};

export const Route = createFileRoute("/catalog")({
  validateSearch: (search: Record<string, unknown>): { view?: "list" } =>
    search.view === "list" ? { view: "list" } : {},
  loader: () => listMeet(),
  pendingComponent: MeetLoadingState,
  errorComponent: MeetErrorState,
  component: MeetPage,
});
