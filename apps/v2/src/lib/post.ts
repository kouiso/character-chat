// つぶやきと日記の API の形（サーバと画面で共有する）。
export type FeedItem = {
  id: string;
  body: string;
  imageUrl: string | null;
  createdAt: number;
  seen: boolean;
  fresh: boolean;
};

export type DiaryItem = {
  // JST の YYYY-MM-DD
  day: string;
  body: string;
  inner: string;
  conversationId: string | null;
  fresh: boolean;
  // 書いた時刻。今の表には欄が無いので、サーバはまだ返さない
  writtenAt?: number;
};

export type PostPage<Item> = { items: Item[]; nextCursor: string | null };
