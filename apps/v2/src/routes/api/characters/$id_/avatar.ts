// GET /api/characters/:id/avatar — 顔の絵。配るかは canServeAvatar、実体の探し方は
// resolveAvatar（同梱 → R2 avatars/<鍵> → R2 <鍵>）に閉じ込める。
// ?ref= は保存前の下書きだけが使う口で、取り込み口が発行した形の参照だけを持ち主へ配る。
import { createFileRoute } from "@tanstack/react-router";
import { createDb } from "@v2/db";
import { z } from "zod";

import { canServeAvatar, canServeUnsavedAvatar, resolveAvatar } from "../../../../server/avatar";
import {
  handleAvatarPost,
  isUploadedAvatarRef,
  NEW_CHARACTER_ID,
} from "../../../../server/avatar-upload";
import { listOwnerIds } from "../../../../server/identity";
import { getPlatform } from "../../../../server/platform";

const idSchema = z.string().min(1);

const json = (status: number, code: string): Response => Response.json({ code }, { status });

type AvatarEnv = Awaited<ReturnType<typeof getPlatform>>["env"];

const serveAvatar = async (
  env: AvatarEnv,
  requestUrl: string,
  avatar: string | null,
): Promise<Response> => {
  try {
    const resolved = await resolveAvatar(env, requestUrl, avatar, "serve");
    switch (resolved.status) {
      case "unset":
        return json(404, "avatar_unset");
      case "bad_key":
        return json(400, "avatar_bad_key");
      case "missing":
        return json(404, "avatar_missing");
      case "not_image":
        return json(415, "avatar_not_image");
      default:
        return new Response(resolved.body, {
          headers: {
            "content-type": resolved.type,
            "x-content-type-options": "nosniff",
            // 同じ id の絵は差し替わりうるので immutable にはしない。
            "cache-control": "private, max-age=300",
          },
        });
    }
  } catch {
    return json(502, "avatar_storage_failed");
  }
};

export const handleAvatarRequest = async (id: string, request: Request): Promise<Response> => {
  if (!idSchema.safeParse(id).success) return json(404, "character_not_found");
  const { env } = await getPlatform();
  const owners = await listOwnerIds(createDb(env.DB));
  const unsavedRef = new URL(request.url).searchParams.get("ref");
  if (unsavedRef !== null && !isUploadedAvatarRef(unsavedRef)) {
    return json(400, "avatar_bad_ref");
  }
  if (unsavedRef) {
    const allowed = id === NEW_CHARACTER_ID || (await canServeUnsavedAvatar(env.DB, id, owners));
    if (!allowed) return json(404, "character_not_found");
    return serveAvatar(env, request.url, unsavedRef);
  }
  const servable = await canServeAvatar(env.DB, id, owners);
  if (!servable) return json(404, "character_not_found");
  return serveAvatar(env, request.url, servable.avatar);
};

export const Route = createFileRoute("/api/characters/$id_/avatar")({
  server: {
    handlers: {
      GET: ({ request, params }) => handleAvatarRequest(params.id, request),
      POST: ({ request, params }) => handleAvatarPost(params.id, request),
    },
  },
});
