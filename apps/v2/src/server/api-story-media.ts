// 章からのコミック・プロットビデオ変換（RIT-217）。既存の会話4コマ・動画変換と同じ
// Novita/Runware 経路を使い、生成物は v2_chapter の列へ紐付ける。
import { readSafeMode } from "@v2/db";

import { DELETED_CHARACTER_FAILURE, loadOwnedChapter } from "./api-story-illustration";
import { discardIfStopped, readJob, STOPPED_FAILURE } from "./chapter-stop";
import { LOCAL_USER_ID } from "./identity";
import {
  COMIC_PANEL_COUNT,
  COMIC_PANEL_FRAMING,
  fetchImageBytes,
  pollForImage,
  prepareImageJob,
  readCharacterVisual,
  splitSceneBeats,
  type ImageEnv,
} from "./image-generation";
import { createNovitaClient, type NovitaTxt2ImgInput } from "./image-novita";
import { assertAdultOnly, minorBlocked } from "./minor-guard";
import { getPlatform } from "./platform";
import {
  findTaskItem,
  MOTION_HINT,
  runwareCall,
  uploadFrameImage,
  VIDEO_DURATION_SECONDS,
  VIDEO_MODEL,
  VIDEO_RESOLUTION,
  type VideoEnv,
} from "./video-generation";

type MediaEnv = ImageEnv & VideoEnv;

// ---------- 4コマ ----------

// 1コマ分の生成。失敗は null を返し、呼び出し側でコマ単位の成否を集計する。
const generatePanel = async (deps: {
  env: MediaEnv;
  params: NovitaTxt2ImgInput;
  fetchImpl?: typeof fetch;
}): Promise<string | null> => {
  const { env } = deps;
  try {
    const client = createNovitaClient({
      apiKey: env.NOVITA_API_KEY,
      apiBase: env.MOCK_API_BASE,
      fetchImpl: deps.fetchImpl,
    });
    const taskId = await client.initTxt2Img(deps.params);
    const result = await pollForImage(client, taskId);
    if ("failedReason" in result) return null;
    const bytes = await fetchImageBytes(deps.fetchImpl ?? fetch, result.imageUrl);
    const imageKey = `images/${crypto.randomUUID()}.png`;
    await env.BUCKET.put(imageKey, bytes, { httpMetadata: { contentType: "image/png" } });
    return imageKey;
  } catch {
    return null;
  }
};

export type ChapterComicResult =
  | { ok: true; panels: (string | null)[]; comicUrls: (string | null)[] }
  | { ok: false; status: number; message: string };

type ChapterComicInput = {
  env: MediaEnv;
  storyId: string;
  chapterId: string;
  job?: string;
  fetchImpl?: typeof fetch;
};

const drawChapterComic = async (input: ChapterComicInput): Promise<ChapterComicResult> => {
  const { env } = input;
  const chapter = await loadOwnedChapter(env, input.storyId, input.chapterId);
  if (!chapter) return { ok: false, status: 404, message: "章が見つかりません。" };
  if (chapter.hasCharacter === 0) return DELETED_CHARACTER_FAILURE;
  assertAdultOnly([chapter.narration, chapter.body]);
  const visual = await readCharacterVisual(env.DB, chapter.characterId);
  const safeMode = await readSafeMode(env.DB, LOCAL_USER_ID);
  const beats = splitSceneBeats([chapter.narration, chapter.body].filter(Boolean).join("\n"));

  const jobs = [...new Array(COMIC_PANEL_COUNT).keys()].map((panelIndex) => {
    const scene = [COMIC_PANEL_FRAMING[panelIndex], beats[panelIndex]]
      .filter((part): part is string => typeof part === "string" && part.length > 0)
      .join(", ");
    return {
      panelIndex,
      ...prepareImageJob(
        visual,
        [{ role: "assistant", content: scene }],
        "conversation",
        1,
        undefined,
        {
          safeMode,
          // 本文の場面は safe mode では落とすが、構図指示はこちらが用意した安全な語なので残す。
          safeScene: COMIC_PANEL_FRAMING[panelIndex],
        },
      ),
    };
  });
  if (jobs.some((job) => !job.prompt)) {
    return {
      ok: false,
      status: 422,
      message: "キャラクターの外見設定がないためコミックを生成できません。",
    };
  }

  const panels = await Promise.all(
    jobs.map((job) =>
      generatePanel({
        env,
        params: { prompt: job.prompt, negativePrompt: job.negativePrompt, ...job.params },
        fetchImpl: input.fetchImpl,
      }),
    ),
  );
  const made = panels.filter((key): key is string => key !== null);
  if (await discardIfStopped(env.BUCKET, chapter.id, input.job, made)) return STOPPED_FAILURE;
  // 1 つも描けなかった時に書くと、前の 4コマが消える
  if (made.length === 0)
    return { ok: false, status: 502, message: "4コマを生成できませんでした。" };
  // 生成中に章が消えていたら行へ紐付けられない。先に置いた実体は残さない
  const written = await env.DB.prepare(
    "UPDATE v2_chapter SET comic_keys = ?, updated_at = ? WHERE id = ? RETURNING id",
  )
    .bind(JSON.stringify(panels), Date.now(), chapter.id)
    .first();
  if (!written) {
    await Promise.all(made.map((key) => env.BUCKET.delete(key)));
    return { ok: false, status: 404, message: "章が見つかりません。" };
  }
  return {
    ok: true,
    panels,
    comicUrls: panels.map((key, i) =>
      key ? `/api/chapter-media/${encodeURIComponent(chapter.id)}?panel=${i}` : null,
    ),
  };
};

export const generateChapterComic = (input: ChapterComicInput): Promise<ChapterComicResult> =>
  drawChapterComic(input).catch(minorBlocked);

export const handleChapterComicPost = async (
  storyId: string,
  chapterId: string,
  request: Request,
): Promise<Response> => {
  const { env } = await getPlatform();
  const job = readJob(request);
  const result = await generateChapterComic({ env, storyId, chapterId, job });
  return Response.json(result, { status: result.ok ? 200 : result.status });
};

// コミックの n コマ目の R2 キー。所有者確認つき。
export const readChapterComicPanelKey = async (
  db: D1Database,
  chapterId: string,
  panel: number,
): Promise<string | null> => {
  const row = await db
    .prepare(
      "SELECT c.comic_keys AS keys FROM v2_chapter c JOIN v2_story s ON s.id = c.story_id " +
        "WHERE c.id = ? AND s.user_id = ?",
    )
    .bind(chapterId, LOCAL_USER_ID)
    .first<{ keys: string | null }>();
  if (!row?.keys) return null;
  try {
    const keys = JSON.parse(row.keys) as (string | null)[];
    return keys[panel] ?? null;
  } catch {
    return null;
  }
};

// ---------- プロットビデオ ----------

type ChapterVideoRow = {
  imageKey: string | null;
  videoKey: string | null;
  videoTaskId: string | null;
};

const loadChapterMedia = async (
  env: MediaEnv,
  storyId: string,
  chapterId: string,
): Promise<ChapterVideoRow | null> =>
  env.DB.prepare(
    "SELECT c.image_key AS imageKey, c.video_key AS videoKey, c.video_task_id AS videoTaskId " +
      "FROM v2_chapter c JOIN v2_story s ON s.id = c.story_id " +
      "WHERE c.id = ? AND c.story_id = ? AND s.user_id = ?",
  )
    .bind(chapterId, storyId, LOCAL_USER_ID)
    .first<ChapterVideoRow>();

const failVideo = async (
  env: MediaEnv,
  chapterId: string,
  reason: string,
): Promise<{ ok: false; status: number; message: string }> => {
  await env.DB.prepare("UPDATE v2_chapter SET video_task_id = NULL, updated_at = ? WHERE id = ?")
    .bind(Date.now(), chapterId)
    .run();
  return { ok: false, status: 502, message: `動画を生成できませんでした（${reason}）。` };
};

export type ChapterVideoResult =
  | { ok: true; status: "processing" | "ok"; videoUrl?: string }
  | { ok: false; status: number; message: string };

// 上流への起動部分。失敗は failVideo が task id 消去をまとめて処理する。
const launchVideo = async (
  env: MediaEnv,
  deps: {
    chapterId: string;
    imageKey: string;
    prompt: string;
    fetchImpl?: typeof fetch;
  },
): Promise<ChapterVideoResult> => {
  try {
    const mediaUUID = await uploadFrameImage(env, deps.fetchImpl ?? fetch, deps.imageKey);
    const taskUUID = crypto.randomUUID();
    const { error } = await runwareCall(env, deps.fetchImpl ?? fetch, {
      taskType: "videoInference",
      taskUUID,
      model: VIDEO_MODEL,
      positivePrompt: deps.prompt,
      duration: VIDEO_DURATION_SECONDS,
      resolution: VIDEO_RESOLUTION,
      inputs: { frameImages: [{ image: mediaUUID, frame: "first" }] },
      deliveryMethod: "async",
      safety: { checkContent: false },
    });
    if (error) return await failVideo(env, deps.chapterId, error);
    await env.DB.prepare("UPDATE v2_chapter SET video_task_id = ?, updated_at = ? WHERE id = ?")
      .bind(taskUUID, Date.now(), deps.chapterId)
      .run();
    return { ok: true, status: "processing" };
  } catch (error) {
    return await failVideo(
      env,
      deps.chapterId,
      error instanceof Error ? error.message : String(error),
    );
  }
};

// 起動: 章挿絵を first-frame に Runware videoInference へ投げ、task id を章へ残す。
type ChapterVideoInput = {
  env: MediaEnv;
  storyId: string;
  chapterId: string;
  fetchImpl?: typeof fetch;
};

const animateChapter = async (input: ChapterVideoInput): Promise<ChapterVideoResult> => {
  const { env } = input;
  const chapter = await loadOwnedChapter(env, input.storyId, input.chapterId);
  if (!chapter) return { ok: false, status: 404, message: "章が見つかりません。" };
  if (chapter.hasCharacter === 0) return DELETED_CHARACTER_FAILURE;
  const media = await loadChapterMedia(env, input.storyId, input.chapterId);
  if (!media?.imageKey) {
    return { ok: false, status: 422, message: "先に章の挿絵を生成してください。" };
  }
  // 指示文は冒頭だけでも、確認は章の本文の全部で行う
  assertAdultOnly([chapter.narration, chapter.body]);
  const promptBase = [chapter.narration, chapter.body.slice(0, 200)]
    .filter(Boolean)
    .join(" ")
    .slice(0, 300);
  return launchVideo(env, {
    chapterId: chapter.id,
    imageKey: media.imageKey,
    prompt: promptBase ? `${promptBase}, ${MOTION_HINT}` : MOTION_HINT,
    fetchImpl: input.fetchImpl,
  });
};

export const startChapterVideo = (input: ChapterVideoInput): Promise<ChapterVideoResult> =>
  animateChapter(input).catch(minorBlocked);

// 完了した動画の取得→R2→章への保存。
const completeChapterVideo = async (
  env: MediaEnv,
  task: { chapterId: string; taskId: string; upstreamUrl: string },
  videoUrl: string,
  fetchImpl: typeof fetch,
): Promise<ChapterVideoResult> => {
  const response = await fetchImpl(task.upstreamUrl);
  if (!response.ok) {
    return { ok: false, status: 502, message: "動画の取得に失敗しました。" };
  }
  const bytes = await response.arrayBuffer();
  const videoKey = `videos/${crypto.randomUUID()}.mp4`;
  await env.BUCKET.put(videoKey, bytes, { httpMetadata: { contentType: "video/mp4" } });
  // 受け取っている間に止めた・つくり直した task の物は書かない
  const written = await env.DB.prepare(
    "UPDATE v2_chapter SET video_key = ?, video_task_id = NULL, updated_at = ? " +
      "WHERE id = ? AND video_task_id = ? RETURNING id",
  )
    .bind(videoKey, Date.now(), task.chapterId, task.taskId)
    .first();
  if (!written) {
    await env.BUCKET.delete(videoKey);
    return STOPPED_FAILURE;
  }
  return { ok: true, status: "ok", videoUrl };
};

// Runware の getResponse で動画の upstream URL を引く。未完了は url 無し。
const queryUpstreamVideoUrl = async (
  env: MediaEnv,
  taskId: string,
  fetchImpl: typeof fetch,
): Promise<{ url?: string; error?: string; taskError?: string }> => {
  const { data, error, taskError } = await runwareCall(env, fetchImpl, {
    taskType: "getResponse",
    taskUUID: taskId,
  });
  if (error) return { error, taskError };
  const item = findTaskItem(data, "videoInference", taskId);
  const url = item && typeof item.videoURL === "string" ? item.videoURL : undefined;
  return { url };
};

// 起動済みの task を上流へ問い合わせ、失敗・未完了・完成へ終端化する。
const settleChapterVideo = async (deps: {
  env: MediaEnv;
  chapterId: string;
  taskId: string;
  videoUrl: string;
  fetchImpl: typeof fetch;
}): Promise<ChapterVideoResult> => {
  const polled = await queryUpstreamVideoUrl(deps.env, deps.taskId, deps.fetchImpl);
  // 上流が task の失敗を返した時だけ番号を外す。通信の失敗で外すと完成品を受け取れない
  if (polled.taskError) return failVideo(deps.env, deps.chapterId, polled.taskError);
  if (polled.error) {
    return {
      ok: false,
      status: 502,
      message: `動画の状態を取得できませんでした（${polled.error}）。`,
    };
  }
  if (!polled.url) return { ok: true, status: "processing" };
  return completeChapterVideo(
    deps.env,
    { chapterId: deps.chapterId, taskId: deps.taskId, upstreamUrl: polled.url },
    deps.videoUrl,
    deps.fetchImpl,
  );
};

// 完了問い合わせ。videoURL が来たら R2 へ保存して video_key を章へ書く。
export const pollChapterVideo = async (input: {
  env: MediaEnv;
  storyId: string;
  chapterId: string;
  fetchImpl?: typeof fetch;
}): Promise<ChapterVideoResult> => {
  const { env } = input;
  const chapter = await loadOwnedChapter(env, input.storyId, input.chapterId);
  if (!chapter) return { ok: false, status: 404, message: "章が見つかりません。" };
  const media = await loadChapterMedia(env, input.storyId, input.chapterId);
  const videoUrl = `/api/chapter-video/${encodeURIComponent(chapter.id)}`;
  // task がある間はつくり直し中。前のクリップがあっても完成扱いにしない
  if (!media?.videoTaskId) {
    if (media?.videoKey) return { ok: true, status: "ok", videoUrl };
    return { ok: false, status: 409, message: "動画生成を先に起動してください。" };
  }
  return settleChapterVideo({
    env,
    chapterId: chapter.id,
    taskId: media.videoTaskId,
    videoUrl,
    fetchImpl: input.fetchImpl ?? fetch,
  });
};

export const handleChapterVideoPost = async (
  storyId: string,
  chapterId: string,
): Promise<Response> => {
  const { env } = await getPlatform();
  const result = await startChapterVideo({ env, storyId, chapterId });
  return Response.json(result, { status: result.ok ? 202 : result.status });
};

export const handleChapterVideoGet = async (
  storyId: string,
  chapterId: string,
): Promise<Response> => {
  const { env } = await getPlatform();
  const result = await pollChapterVideo({ env, storyId, chapterId });
  return Response.json(result, { status: result.ok ? 200 : result.status });
};

// 「止める」。task を外せば、上流で出来上がっても受け取らない
export const handleChapterVideoDelete = async (
  storyId: string,
  chapterId: string,
): Promise<Response> => {
  const { env } = await getPlatform();
  if (!(await loadChapterMedia(env, storyId, chapterId)))
    return Response.json({ error: "chapter_not_found" }, { status: 404 });
  await env.DB.prepare("UPDATE v2_chapter SET video_task_id = NULL, updated_at = ? WHERE id = ?")
    .bind(Date.now(), chapterId)
    .run();
  return Response.json({ ok: true });
};

// 章動画の配信用キー。所有者確認つき。
export const readChapterVideoKey = async (
  db: D1Database,
  chapterId: string,
): Promise<string | null> => {
  const row = await db
    .prepare(
      "SELECT c.video_key AS videoKey FROM v2_chapter c JOIN v2_story s ON s.id = c.story_id " +
        "WHERE c.id = ? AND s.user_id = ?",
    )
    .bind(chapterId, LOCAL_USER_ID)
    .first<{ videoKey: string | null }>();
  return row?.videoKey ?? null;
};
