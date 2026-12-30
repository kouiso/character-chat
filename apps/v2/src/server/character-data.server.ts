import {
  createDb,
  listCharacterSummaries,
  listConversations,
  loadCharacter,
  readPinnedCharacterId,
} from "@v2/db";

import { listCharacterConversations } from "./conversation-list";
import { listOwnerIds, LOCAL_USER_ID } from "./identity";
import { getPlatform } from "./platform";

import type { CharacterListItem, ProfileData } from "./characters";

export const listCharacterRows = async (): Promise<CharacterListItem[]> => {
  const { env } = await getPlatform();
  const db = createDb(env.DB);
  return listCharacterSummaries(db, await listOwnerIds(db));
};

export const readCharacter = async (id: string): ReturnType<typeof loadCharacter> => {
  const { env } = await getPlatform();
  const db = createDb(env.DB);
  return loadCharacter(db, id, await listOwnerIds(db));
};

export const listSavedConversationRows = async () => {
  const { env } = await getPlatform();
  return listConversations(createDb(env.DB), LOCAL_USER_ID);
};

export const readPinnedId = async (): Promise<string | null> => {
  const { env } = await getPlatform();
  return readPinnedCharacterId(env.DB, LOCAL_USER_ID);
};

// プロフィールの「紹介」。版が無い子・壊れた版は紹介なしで出す
const readIntro = async (db: D1Database, characterId: string): Promise<string> => {
  const row = await db
    .prepare(
      "SELECT json_extract(v.content_json, '$.bio') AS bio FROM character c " +
        "JOIN character_version v ON v.id = c.current_version_id " +
        "WHERE c.id = ? AND json_valid(v.content_json)",
    )
    .bind(characterId)
    .first<{ bio: string | null }>();
  return row?.bio ?? "";
};

export const readProfileData = async (id: string): Promise<ProfileData | null> => {
  const { ok } = await readCharacter(id);
  if (!ok) return null;
  const { env } = await getPlatform();
  const [intro, conversations, pinnedId, kept] = await Promise.all([
    readIntro(env.DB, id),
    listCharacterConversations(env.DB, id, LOCAL_USER_ID),
    readPinnedCharacterId(env.DB, LOCAL_USER_ID),
    env.DB.prepare("SELECT 1 AS x FROM v2_character_keep WHERE character_id = ? AND user_id = ?")
      .bind(id, LOCAL_USER_ID)
      .first(),
  ]);
  // 1 つ目の札は名前の下の「ひとこと」（ホーム・マイの副の行と同じ読み方）
  const [headline = "", ...tags] = ok.tags;
  return {
    character: {
      id: ok.id,
      name: ok.name,
      avatar: ok.avatar,
      greeting: ok.greeting,
      headline,
      intro,
      tags,
      official: ok.isOfficial,
    },
    conversations,
    pinned: pinnedId === id,
    saved: kept !== null,
  };
};
