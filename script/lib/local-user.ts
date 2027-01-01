import { readFileSync } from "node:fs";

// ローカルの本人の ID。正本は route-context.ts の LOCAL_USER_EMAIL で、公開リポジトリに写しを増やさない。
// route-context.ts は Cloudflare の型を前提にしていて、Node 用の型の検査では import できないので、値だけを読む。
const source = readFileSync(
  new URL("../../functions/api/lib/route-context.ts", import.meta.url),
  "utf8",
);
const email = /^export const LOCAL_USER_EMAIL = "([^"]+)";$/m.exec(source)?.[1];
if (!email) throw new Error("route-context.ts から LOCAL_USER_EMAIL を読めない");

export const LOCAL_USER_EMAIL = email;
