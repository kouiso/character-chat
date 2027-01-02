// 「いつもの子」の API クライアント（板 Profile）。
export const setCharacterPinned = async (characterId: string, pinned: boolean): Promise<void> => {
  const res = await fetch(`/api/characters/${encodeURIComponent(characterId)}/pin`, {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ pinned }),
  });
  if (!res.ok) throw new Error(`pin ${res.status}`);
};
