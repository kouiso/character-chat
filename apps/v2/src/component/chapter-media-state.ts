// 章の挿絵・4コマ・クリップの状態。同時に進めるのは 1 つだけ（板は他の行の操作を隠す）。
import { useEffect, useEffectEvent, useRef, useState } from "react";

import {
  ApiError,
  generateComic,
  generateIllustration,
  parseComicKeys,
  pollVideo,
  startVideo,
  stopDrawing,
  stopVideo,
  type StoryChapter,
} from "../lib/stories";

export type MediaKind = "illustration" | "comic" | "clip";

export type MediaJob = {
  kind: MediaKind;
  phase: "running" | "long" | "stopped" | "failed";
  // 前の物があった。「描き直し」の文にする
  redo: boolean;
};

export type ChapterMediaKeys = {
  illustration: string | null;
  comic: (string | null)[];
  clip: string | null;
};

// 板に秒数の指定は無い。画像は数十秒、クリップは数分かかる
const LONG_MS = { illustration: 20_000, comic: 20_000, clip: 180_000 };
const POLL_MS = 2000;
const POLL_LIMIT_MS = 15 * 60_000;
// 一時の失敗で「つくれませんでした」にすると、やり直しで二重につくる
const POLL_ERRORS = 3;

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const has = (media: ChapterMediaKeys, kind: MediaKind): boolean =>
  kind === "comic" ? media.comic.some(Boolean) : Boolean(media[kind]);

export const useChapterMedia = ({
  storyId,
  chapter,
  onStale,
}: {
  storyId: string;
  chapter: StoryChapter;
  // 章や子が別の所で消えていた時に読み直す
  onStale: () => void;
}) => {
  const [media, setMedia] = useState<ChapterMediaKeys>(() => ({
    illustration: chapter.imageKey,
    comic: parseComicKeys(chapter.comicKeys),
    clip: chapter.videoKey,
  }));
  // つくり途中で開いた時は、続きから待つ
  const resuming = Boolean(chapter.videoTaskId);
  const [job, setJob] = useState<MediaJob | null>(() =>
    resuming ? { kind: "clip", phase: "running", redo: Boolean(chapter.videoKey) } : null,
  );
  const [noVisual, setNoVisual] = useState(false);
  // 止めた・画面を離れたあとに届く返事を捨てるための番号
  const seq = useRef(0);
  const drawJob = useRef("");
  const stopping = useRef<Promise<boolean> | null>(null);
  // seq は画面を離れても進むので、止めた番号は別に持つ
  const stopped = useRef(new Set<number>());

  const running = job?.phase === "running" || job?.phase === "long";
  const busy = useRef(resuming);

  const longKind = job?.phase === "running" ? job.kind : null;
  useEffect(() => {
    if (!longKind) return;
    const timer = setTimeout(
      () => setJob((current) => current && { ...current, phase: "long" }),
      LONG_MS[longKind],
    );
    return () => clearTimeout(timer);
  }, [longKind]);

  const fail = (kind: MediaKind, redo: boolean, error: unknown) => {
    const status = error instanceof ApiError ? error.status : 0;
    busy.current = false;
    if (status === 422 && kind !== "clip") {
      setNoVisual(true);
      setJob(null);
      return;
    }
    setJob({ kind, phase: "failed", redo });
    if (status === 404 || status === 409) onStale();
  };

  const finish = (patch: Partial<ChapterMediaKeys>) => {
    busy.current = false;
    setMedia((current) => ({ ...current, ...patch }));
    setJob(null);
  };

  // 止めの返事を待ち、止まっていたら届いた物は使わない
  const stale = async (mine: number) => {
    if (stopping.current) await stopping.current;
    return mine !== seq.current;
  };

  const poll = async (mine: number, redo: boolean) => {
    const until = Date.now() + POLL_LIMIT_MS;
    let errors = 0;
    while (Date.now() < until) {
      try {
        const result = await pollVideo(storyId, chapter.id);
        if (await stale(mine)) return;
        // 鍵は配信側で引くので、ここでは差し替わった事だけ分かればよい
        if (result.status === "ok") return finish({ clip: `done-${Date.now()}` });
        errors = 0;
      } catch (error) {
        if (await stale(mine)) return;
        errors += 1;
        if (errors >= POLL_ERRORS) return fail("clip", redo, error);
      }
      await wait(POLL_MS);
      if (mine !== seq.current) return;
    }
    fail("clip", redo, null);
  };

  const run = async (kind: MediaKind, mine: number, redo: boolean) => {
    try {
      if (kind === "illustration") {
        const result = await generateIllustration(storyId, chapter.id, drawJob.current);
        if (!(await stale(mine))) finish({ illustration: result.imageKey });
      } else if (kind === "comic") {
        const result = await generateComic(storyId, chapter.id, drawJob.current);
        if (!(await stale(mine))) finish({ comic: result.panels });
      } else {
        await startVideo(storyId, chapter.id);
        // 起動を待つ間に止めると、止めが task より先に届くので、もう一度外す
        // 離れただけなら task を残し、開き直した時に続きから待つ
        if (!(await stale(mine))) await poll(mine, redo);
        else if (stopped.current.has(mine)) void stopVideo(storyId, chapter.id).catch(() => {});
      }
    } catch (error) {
      if (!(await stale(mine))) fail(kind, redo, error);
    }
  };

  const start = (kind: MediaKind) => {
    // 同じ描画の間の二度押しは state では防げない
    if (busy.current) return;
    busy.current = true;
    seq.current += 1;
    drawJob.current = crypto.randomUUID();
    const redo = has(media, kind);
    setJob({ kind, phase: "running", redo });
    void run(kind, seq.current, redo);
  };

  const stop = async () => {
    if (!job || !running || stopping.current) return;
    const { kind, redo } = job;
    const mine = seq.current;
    const request =
      kind === "clip"
        ? stopVideo(storyId, chapter.id)
        : stopDrawing(storyId, chapter.id, kind, drawJob.current);
    // 止められなかった時は、描いている表示のままにする
    stopping.current = request.then(
      () => {
        stopped.current.add(mine);
        if (mine === seq.current) {
          seq.current += 1;
          busy.current = false;
          setJob({ kind, phase: "stopped", redo });
        }
        return true;
      },
      () => false,
    );
    await stopping.current;
    stopping.current = null;
  };

  const resume = useEffectEvent(() => {
    if (resuming) void poll(seq.current, Boolean(chapter.videoKey));
  });
  // 章ごとに画面を作り直すので、開いた時の 1 回だけでよい
  useEffect(() => {
    resume();
    return () => {
      seq.current += 1;
    };
  }, []);

  return { media, job, running, noVisual, start, stop };
};
