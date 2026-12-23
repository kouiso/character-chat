// 挿絵・4コマの「止める」。生成は 1 回の要求の中で走るので、画面が切るだけでは書き込みが
// 止まらない。止めた印を R2 に置き、書き込みの直前に見る（列を足さずに済ます）。
import { LOCAL_USER_ID } from "./identity";
import { getPlatform } from "./platform";

// 画面が 1 回の生成ごとに作る番号。R2 のキーに入るので形を絞る
const JOB_PATTERN = /^[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}$/;

const stopKey = (chapterId: string, job: string): string => `stop/${chapterId}/${job}`;

export const readJob = (request: Request): string | undefined => {
  const job = new URL(request.url).searchParams.get("job");
  return job && JOB_PATTERN.test(job) ? job : undefined;
};

export const STOPPED_FAILURE: { ok: false; status: 409; message: string } = {
  ok: false,
  status: 409,
  message: "stopped",
};

// 止められていたら、描き上がった実体を捨てて true
export const discardIfStopped = async (
  bucket: R2Bucket,
  chapterId: string,
  job: string | undefined,
  madeKeys: string[],
): Promise<boolean> => {
  if (!job || !(await bucket.get(stopKey(chapterId, job)))) return false;
  await Promise.all([...madeKeys, stopKey(chapterId, job)].map((key) => bucket.delete(key)));
  return true;
};

export const handleChapterJobStop = async (
  storyId: string,
  chapterId: string,
  job: string | undefined,
): Promise<Response> => {
  if (!job) return Response.json({ error: "invalid_job" }, { status: 400 });
  const { env } = await getPlatform();
  const owned = await env.DB.prepare(
    "SELECT c.id FROM v2_chapter c JOIN v2_story s ON s.id = c.story_id " +
      "WHERE c.id = ? AND c.story_id = ? AND s.user_id = ?",
  )
    .bind(chapterId, storyId, LOCAL_USER_ID)
    .first();
  if (!owned) return Response.json({ error: "chapter_not_found" }, { status: 404 });
  await env.BUCKET.put(stopKey(chapterId, job), "");
  return Response.json({ ok: true });
};
