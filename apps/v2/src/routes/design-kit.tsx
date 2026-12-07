import { createFileRoute } from "@tanstack/react-router";

import { DesignKitScreen } from "../component/design-kit-screen";

export const Route = createFileRoute("/design-kit")({
  component: DesignKitScreen,
});
