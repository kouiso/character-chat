// Firebase App Distribution（FAD）の宛先に使う、持ち主本人のメールアドレスを Firebase から引く。
//
// なぜ: このリポジトリは公開なので、アドレスをコードに書かない。写しを変数にも持たず、Firebase に
// 登録済みのテスターの中から、下のハッシュと合う 1 人だけを選ぶ。ほかの人がプロジェクトに足されても、
// ハッシュが合わないので届かない。
//
// 使い方（FAD_ACCESS_TOKEN に Google の access token）:
//   node script/native/fad-owner.ts <Firebase のプロジェクト番号>
// 出力はアドレスそのもの。呼ぶ側は、使う前に ::add-mask:: でログから隠す。
import { createHash } from "node:crypto";
import process from "node:process";
import { pathToFileURL } from "node:url";

type Tester = { name: string };

/** 持ち主のアドレス（小文字）の sha256。fad-distribute.sh の ALLOWED_TESTER_SHA256 と同じ値 */
export const OWNER_SHA256 = "a0b21ea3a8b178b252e57ae5ddfdd978211fba7d4ff439b6b4dbbffb55c61be4";

export const sha256 = (text: string) =>
  createHash("sha256").update(text.trim().toLowerCase()).digest("hex");

/** テスター一覧（name は projects/<番号>/testers/<アドレス>）から、ハッシュの合う 1 人を選ぶ */
export function pickOwner(testers: Tester[], ownerHash = OWNER_SHA256) {
  const emails = testers.map((t) => t.name.split("/").at(-1) ?? "");
  const owner = emails.find((email) => sha256(email) === ownerHash);
  if (!owner) throw new Error(`テスター ${testers.length} 人の中に持ち主が居ない`);
  // 送る側のスクリプトは小文字に直して使う。ログで伏せる文字列も同じ形にする。
  return owner.toLowerCase();
}

export async function fetchTesters(project: string, token: string) {
  const testers: Tester[] = [];
  let pageToken = "";
  do {
    const url = new URL(
      `https://firebaseappdistribution.googleapis.com/v1/projects/${project}/testers`,
    );
    url.searchParams.set("pageSize", "1000");
    if (pageToken) url.searchParams.set("pageToken", pageToken);
    const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
    // 応答の本文はアドレスを含み得るので、番号だけを出す
    if (!res.ok) throw new Error(`テスターの一覧を読めない（HTTP ${res.status}）`);
    const page = (await res.json()) as { testers?: Tester[]; nextPageToken?: string };
    testers.push(...(page.testers ?? []));
    pageToken = page.nextPageToken ?? "";
  } while (pageToken);
  return testers;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  try {
    const project = process.argv[2] ?? "";
    const token = process.env.FAD_ACCESS_TOKEN;
    if (!/^\d+$/.test(project)) throw new Error("使い方: fad-owner.ts <プロジェクト番号>");
    if (!token) throw new Error("FAD_ACCESS_TOKEN が無い");
    console.log(pickOwner(await fetchTesters(project, token)));
  } catch (error) {
    console.error(`::error::${error instanceof Error ? error.message : error}`);
    process.exit(1);
  }
}
