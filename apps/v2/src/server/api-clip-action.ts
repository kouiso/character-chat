// DELETE /api/clips/:id と POST /api/clips/:id/{cancel,dismiss,retry}。
import { clipErrorResponse } from "./api-clips";
import { cancelClip, deleteClip, dismissClip, retryClip } from "./clip-action";
import { LOCAL_USER_ID } from "./identity";
import { getPlatform } from "./platform";

const respond = async (
  run: (env: Awaited<ReturnType<typeof getPlatform>>["env"]) => Promise<object>,
): Promise<Response> => {
  try {
    const { env } = await getPlatform();
    return Response.json(await run(env));
  } catch (error) {
    return clipErrorResponse(error);
  }
};

export const handleClipCancelRequest = (clipId: string) =>
  respond((env) => cancelClip(env.DB, LOCAL_USER_ID, clipId));

export const handleClipDeleteRequest = (clipId: string) =>
  respond(async (env) => {
    await deleteClip(env, LOCAL_USER_ID, clipId);
    return { status: "deleted" };
  });

export const handleClipDismissRequest = (clipId: string) =>
  respond(async (env) => {
    await dismissClip(env.DB, LOCAL_USER_ID, clipId);
    return { status: "dismissed" };
  });

export const handleClipRetryRequest = (clipId: string) =>
  respond((env) => retryClip({ env, userId: LOCAL_USER_ID, clipId }));
