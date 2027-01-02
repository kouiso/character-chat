// プロフィール（板 Profile）。編集は「…」から別の画面へ。
import { createFileRoute, getRouteApi } from "@tanstack/react-router";

import { ProfileGone, ProfileLoading, ProfileScreen } from "../../component/profile-screen";
import { getProfile } from "../../server/characters";

import "../../component/profile-screen.css";

const routeApi = getRouteApi("/characters/$id");

const ProfilePage = () => {
  const profile = routeApi.useLoaderData();
  if (!profile) return <ProfileGone />;
  return <ProfileScreen key={profile.character.id} {...profile} />;
};

export const Route = createFileRoute("/characters/$id")({
  loader: ({ params, abortController }) =>
    getProfile({ data: params.id, signal: abortController.signal }),
  pendingComponent: ProfileLoading,
  component: ProfilePage,
});
