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

// プロフィールの「ひとこと」と「紹介」。版が無い子・壊れた版は両方なしで出す
const readProfileText = async (
  db: D1Database,
  characterId: string,
): Promise<{ tagline: string; intro: string }> => {
  const row = await db
    .prepare(
      "SELECT json_extract(v.content_json, '$.tagline') AS tagline, " +
        "json_extract(v.content_json, '$.bio') AS bio FROM character c " +
        "JOIN character_version v ON v.id = c.current_version_id " +
        "WHERE c.id = ? AND json_valid(v.content_json)",
    )
    .bind(characterId)
    .first<{ tagline: string | null; bio: string | null }>();
  return { tagline: row?.tagline ?? "", intro: row?.bio ?? "" };
};

export const readProfileData = async (id: string): Promise<ProfileData | null> => {
  const { ok } = await readCharacter(id);
  if (!ok) return null;
  const { env } = await getPlatform();
  const [text, conversations, pinnedId, kept] = await Promise.all([
    readProfileText(env.DB, id),
    listCharacterConversations(env.DB, id, LOCAL_USER_ID),
    readPinnedCharacterId(env.DB, LOCAL_USER_ID),
    env.DB.prepare("SELECT 1 AS x FROM v2_character_keep WHERE character_id = ? AND user_id = ?")
      .bind(id, LOCAL_USER_ID)
      .first(),
  ]);
  // 編集で入れた「ひとこと」が無い子は、1 つ目の札を名前の下に出す（ホーム・マイの副の行と同じ読み方）
  const [headline = "", ...tags] = text.tagline ? [text.tagline, ...ok.tags] : ok.tags;
  return {
    character: {
      id: ok.id,
      name: ok.name,
      avatar: ok.avatar,
      greeting: ok.greeting,
      headline,
      intro: text.intro,
      tags,
      official: ok.isOfficial,
    },
    conversations,
    pinned: pinnedId === id,
    saved: kept !== null,
  };
};
