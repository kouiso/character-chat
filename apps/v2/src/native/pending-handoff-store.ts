// 外のブラウザにいる間に Android がアプリを畳むことがある。戻ってきた時に依頼の秘密鍵が
// 消えとると印を開けんので、取り出せん形の鍵のまま端末の IndexedDB に置いておく。

import { type PendingHandoff, pendingHandoffSchema } from "./handoff-client";

const DATABASE_NAME = "character-chat-native";
const STORE_NAME = "handoff";
const PENDING_KEY = "pending";

const openDatabase = (): Promise<IDBDatabase> =>
  new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE_NAME, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE_NAME);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });

const run = async <T>(
  mode: IDBTransactionMode,
  action: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T> => {
  const database = await openDatabase();
  try {
    // 要求が成功しても書き込みの確定で失敗することがあるので、取引の完了まで待つ。
    return await new Promise<T>((resolve, reject) => {
      const transaction = database.transaction(STORE_NAME, mode);
      const request = action(transaction.objectStore(STORE_NAME));
      transaction.oncomplete = () => resolve(request.result);
      transaction.onabort = () => reject(transaction.error ?? request.error);
      transaction.onerror = () => reject(transaction.error ?? request.error);
    });
  } finally {
    database.close();
  }
};

export const pendingHandoffStore = {
  save: async (pending: PendingHandoff): Promise<void> => {
    await run("readwrite", (store) => store.put(pending, PENDING_KEY));
  },
  // 形が合わん値（古い版が保存したもの等）は無いものとして扱い、新しい依頼からやり直させる。
  load: async (): Promise<PendingHandoff | undefined> => {
    const stored = await run<unknown>("readonly", (store) => store.get(PENDING_KEY));
    const parsed = pendingHandoffSchema.safeParse(stored);
    return parsed.success ? parsed.data : undefined;
  },
  clear: async (): Promise<void> => {
    await run("readwrite", (store) => store.delete(PENDING_KEY));
  },
};

export type PendingHandoffStore = typeof pendingHandoffStore;
