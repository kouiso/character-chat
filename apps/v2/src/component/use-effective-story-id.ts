import { useCallback, useState } from "react";

// 履歴を読む前は URL の storyId を使い、読んだ後は DB の結び付きを正にする。
// null は「未読」と「結び付き無し」で意味が違うので、読了の印を分ける。
export const useEffectiveStoryId = (initialStoryId?: string) => {
  const [linked, setLinked] = useState<{ loaded: boolean; storyId: string | null }>({
    loaded: false,
    storyId: null,
  });
  const setLinkedStoryId = useCallback((storyId: string | null) => {
    setLinked({ loaded: true, storyId });
  }, []);
  return {
    effectiveStoryId: linked.loaded ? linked.storyId : (initialStoryId ?? null),
    setLinkedStoryId,
  };
};
