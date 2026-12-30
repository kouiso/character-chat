// AI がおぼえた好み（板 LearnedPrefs）。マイと設定から入る。
import { createFileRoute } from "@tanstack/react-router";

import { LearnedPreferenceScreen } from "../component/learned-preference-screen";

export const Route = createFileRoute("/preferences")({
  component: LearnedPreferenceScreen,
});
