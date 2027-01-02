import { createServerFn } from "@tanstack/react-start";

import type { ConversationListItem } from "./conversation-list";

export type CharacterListItem = {
  id: string;
  name: string;
  avatar: string | null;
  // マイ画面の副行に出す。先頭の札だけ使う
  tags: string[];
  canEdit: boolean;
  playCount: number;
};

export type ProfileCharacter = {
  id: string;
  name: string;
  avatar: string | null;
  greeting: string;
  headline: string;
  intro: string;
  tags: string[];
  official: boolean;
};

export type ProfileData = {
  character: ProfileCharacter;
  // 新しい順。0 件なら「まだ話していない子」
  conversations: ConversationListItem[];
  pinned: boolean;
  saved: boolean;
};

export const toCharacterDisplay = <Character extends { id: string; name: string }>(
  character: Character | null,
) => (character ? { id: character.id, name: character.name } : null);

export const listCharacters = createServerFn({ method: "GET" }).handler(
  async (): Promise<CharacterListItem[]> => {
    const { listCharacterRows } = await import("./character-data.server");
    return listCharacterRows();
  },
);

export const getCharacter = createServerFn({ method: "GET" })
  .validator((id: string) => id)
  .handler(
    async ({
      data: id,
    }): Promise<{
      id: string;
      name: string;
      avatar: string | null;
      greeting: string;
      tags: string[];
    } | null> => {
      const { readCharacter } = await import("./character-data.server");
      const { ok } = await readCharacter(id);
      // チャット画面のバブル横アイコンに avatar、会話冒頭の「初回のひとこと」に greeting、
      // プロフィールの札行に tags を使う。
      return ok
        ? { id: ok.id, name: ok.name, avatar: ok.avatar, greeting: ok.greeting, tags: ok.tags }
        : null;
    },
  );

export const listSavedConversations = createServerFn({ method: "GET" }).handler(async () => {
  const { listSavedConversationRows } = await import("./character-data.server");
  return listSavedConversationRows();
});

export const getProfile = createServerFn({ method: "GET" })
  .validator((id: string) => id)
  .handler(async ({ data: id }): Promise<ProfileData | null> => {
    const { readProfileData } = await import("./character-data.server");
    return readProfileData(id);
  });

export const getPinnedCharacterId = createServerFn({ method: "GET" }).handler(
  async (): Promise<string | null> => {
    const { readPinnedId } = await import("./character-data.server");
    return readPinnedId();
  },
);
