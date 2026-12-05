// /settings（設定）ページ用の server fn。/api/settings の GET と同じ読みを
// loader から直接呼ぶ（server/meet.ts・server/characters.ts と同じ分割）。
import { createServerFn } from "@tanstack/react-start";

import { LOCAL_USER_ID } from "./identity";
import { getPlatform } from "./platform";
import { readUserSettingsCore } from "./user-settings";
import type { UserSettings } from "../component/settings-screen";

export const getUserSettings = createServerFn({ method: "GET" }).handler(
  async (): Promise<UserSettings> => {
    const { env } = await getPlatform();
    return await readUserSettingsCore(env.DB, LOCAL_USER_ID);
  },
);
