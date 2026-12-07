import { env, waitUntil } from "cloudflare:workers";

export const getPlatform = async () => ({ env });

// 保存応答を待たせない後処理の入口。cloudflare:workers へ直接触れる場所を
// ここへ寄せ、テストでは応答後の完了まで確かめられるようにする。
export const runAfterResponse = (job: Promise<unknown>): void => waitUntil(job);
