import { createFileRoute, getRouteApi } from "@tanstack/react-router";

import { CreateWizard } from "../../component/create-wizard";
import { readCharacterEditorIdentity } from "../../server/character-editor-identity";

const routeApi = getRouteApi("/characters/wizard");

export const WizardPage = () => {
  const { ownerUserId } = routeApi.useLoaderData();
  return <CreateWizard ownerUserId={ownerUserId} />;
};

export const Route = createFileRoute("/characters/wizard")({
  loader: () => readCharacterEditorIdentity(),
  component: WizardPage,
});
