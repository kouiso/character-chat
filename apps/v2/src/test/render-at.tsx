// renderRoute は <main> が出るまで待つので、<main> を持たない部品にはこちらを使う。
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { render, waitFor } from "@testing-library/react";

import type { AnyRootRoute } from "@tanstack/react-router";

export const renderAt = async (node: React.ReactNode, at: string, others: string[]) => {
  const root = createRootRoute();
  const router = createRouter({
    routeTree: root.addChildren(
      [at, ...others].map((path, index) =>
        createRoute({
          getParentRoute: (): AnyRootRoute => root,
          path,
          component: () => (index === 0 ? node : <p>移った先</p>),
        }),
      ),
    ),
    history: createMemoryHistory({ initialEntries: [at] }),
  });
  const view = render(<RouterProvider router={router} />);
  await waitFor(() => {
    if (!view.container.firstElementChild) throw new Error("画面がまだ出ていない");
  });
  return { router, ...view };
};
