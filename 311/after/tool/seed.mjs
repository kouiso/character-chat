// 見本データを 1 会話ぶん作る（ローカル D1 専用・全年齢の板の台詞だけ）。
// 使い方: node seed.mjs <apps/v2> <会話ID> [earlier] [earlier2] [single] [image] [video]
import { execFileSync } from "node:child_process";
import fs from "node:fs"; import os from "node:os"; import path from "node:path";
const [app, cid, ...flags] = process.argv.slice(2);
const f = new Set(flags);
const q = (v) => (v === null ? "NULL" : typeof v === "number" ? String(v) : `'${String(v).replaceAll("'", "''")}'`);
const now = Date.now();
const out = [
  `INSERT OR REPLACE INTO user (id,email,created_at) VALUES ('local','local@example.invalid',0);`,
  `INSERT OR IGNORE INTO character (id,user_id,name,avatar,system_prompt,greeting,tags,created_at) VALUES ('demo-rin','local','霜月 鈴','demo/suzu.jpg','あなたは落ち着いた友人の役です。短く話します。','おかえり。','["test"]',0);`,
  `INSERT INTO v2_conversation (id,user_id,character_id,title,relation,thread_id,prompt_version,created_at,updated_at) VALUES (${q(cid)},'local','demo-rin','','',${q("t-" + cid)},'demo',${now},${now});`,
];
const msg = (turn, role, content, { branch = 0, active = 1, image = null, suffix = "" } = {}) =>
  out.push(`INSERT INTO v2_message (id,conversation_id,turn,role,content,image_key,branch_no,active,created_at) VALUES (${q(`${cid}-${turn}-${role[0]}${branch}${suffix}`)},${q(cid)},${turn},${q(role)},${q(content)},${q(image)},${branch},${active},${now + turn * 10 + branch});`);
const REPLY = "<narration>鈴はペンを置き、ソファの端を空けた。</narration><dialogue>「ん。…座れば。\nコーヒー、ぬるいけど」</dialogue>";
const LAST = "<narration>鈴はタブレットを伏せて、こっちを向いた。</narration><dialogue>「いいよ。\n締め切り、明日だし」</dialogue>";
let turn = 1;
if (f.has("earlier2")) {
  msg(turn, "user", "おはよう");
  msg(turn, "assistant", "<narration>鈴はあくびをして、手を振った。</narration><dialogue>「おはよ」</dialogue>");
  turn += 1;
}
if (f.has("earlier")) {
  msg(turn, "user", "こんばんは");
  msg(turn, "assistant", "<narration>鈴は画面から目を離さずに、片手だけ上げた。</narration><dialogue>「…おかえり。\n遅かったじゃん」</dialogue><inner>足音で、もう分かってた。</inner>");
  turn += 1;
}
msg(turn, "user", "ただいま。少しだけ、話を聞いて。");
if (f.has("single")) msg(turn, "assistant", REPLY);
else [REPLY, REPLY, LAST].forEach((c, i) => msg(turn, "assistant", c, { branch: i, active: i === 1 ? 1 : 0 }));
if (f.has("image")) msg(turn + 1, "assistant", "（画像を生成した）", { image: "sub/demo-rin/scene.jpg" });
if (f.has("video")) msg(turn + 1, "assistant", "（動画を生成した）", { image: "videos/dec0de00-0001.mp4" });
const ledger = JSON.stringify({ phase: "intimate", location: "鈴の部屋", time: "金曜の夜", present: [], clothing: {}, position: null, lastEvents: [], items: {} });
for (let t = 1; t < turn; t += 1) out.push(`INSERT INTO v2_ledger (conversation_id,turn,ledger_json,created_at) VALUES (${q(cid)},${t},${q(ledger)},${now});`);
out.push(`INSERT INTO v2_ledger (conversation_id,turn,ledger_json,created_at) VALUES (${q(cid)},${turn},${q(ledger)},${now});`);
const file = path.join(os.tmpdir(), `seed-${cid}.sql`);
fs.writeFileSync(file, out.join("\n"));
execFileSync("pnpm", ["exec", "wrangler", "d1", "execute", "adult-ai-db", "--local", "--persist-to", "../../.wrangler/state", "--file", file], { cwd: app, stdio: "pipe", env: { ...process.env, WRANGLER_SEND_METRICS: "false", CI: "true" } });
fs.unlinkSync(file);
