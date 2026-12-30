// 履歴（板 History）。ホームとマイの「履歴」の行き先。
import { createFileRoute } from "@tanstack/react-router";

import { HistoryScreen } from "../component/history-screen";

export const Route = createFileRoute("/history")({
  component: () => <HistoryScreen />,
});
