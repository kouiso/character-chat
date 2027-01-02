// クリップをつくる（板 ClipCreate）。キャラの生成画像を first-frame にする。
// 画像が無いキャラは作れない（まずトークで画像を生成させる）。
import { useEffect, useRef, useState } from "react";

import { Link } from "@tanstack/react-router";

import { useClipPoll } from "../hook/use-clip-poll";
import { shortCharacterName } from "../lib/character-name";
import { ClipRequestError, postClipAction, startClip } from "../lib/clip-request";
import { dayLabel } from "../lib/day-label";
import { showToast } from "../lib/toast";
import { listClipImages } from "../server/clips";
import { ClipPlayer } from "./clip-player";
import {
  CLIP_EXPECTED_MS,
  ClipProgressCard,
  ClipStoppedCard,
  useElapsed,
} from "./clip-progress-card";
import { ArrowIcon, CheckIcon, ErrorCard, Face, SubHeader } from "./make-screen";

import "./clip-screen.css";

import type { ClippableImage } from "../server/api-clips";
import type { CharacterListItem } from "../server/characters";

type Phase =
  | { kind: "form" }
  | { kind: "busy"; clipId: string | null; since: number }
  | { kind: "stopped" }
  | { kind: "done"; videoUrl: string };

// offline と source は、直し方が違うので分けて出す
type Failure = "failed" | "offline" | "source";

const failureOf = (error: unknown): Failure => {
  if (error instanceof ClipRequestError) {
    return error.code === "source_missing" ? "source" : "failed";
  }
  return !navigator.onLine || error instanceof TypeError ? "offline" : "failed";
};

const rememberStartFailure = (error: unknown, remember: (clipId: string) => void): void => {
  if (error instanceof ClipRequestError && error.clipId) remember(error.clipId);
};

const listReadyFor = (accepted: boolean, phase: Exclude<Phase, { kind: "form" }>): boolean =>
  accepted || phase.kind === "done";

// 選ぶ札は名前の後ろ（下の名前）だけ。板の 5 列に収める
const ClipHeader = () => <SubHeader title="クリップをつくる" back="/create" />;

// 板の 5 列 × 2 段まで見せ、残りは「もっと見る」でひらく（子が多いと画面が札で埋まるため）
const PICKER_FOLDED = 10;

const CharacterPicker = (props: {
  characters: CharacterListItem[];
  value: string;
  onPick: (id: string) => void;
}) => {
  const [open, setOpen] = useState(false);
  const shown = open ? props.characters : props.characters.slice(0, PICKER_FOLDED);
  return (
    <div className="v2-clip-field">
      <h2 className="v2-clip-label">キャラ</h2>
      <div role="radiogroup" aria-label="キャラ" className="v2-clip-picker">
        {shown.map((character) => {
          const selected = character.id === props.value;
          return (
            <button
              key={character.id}
              type="button"
              role="radio"
              aria-checked={selected}
              aria-label={character.name}
              className="v2-clip-pick"
              onClick={() => props.onPick(character.id)}
            >
              <span className="v2-clip-pick-face">
                <Face id={character.id} name={character.name} avatar={character.avatar} />
                {selected && (
                  <span className="v2-clip-pick-check" aria-hidden="true">
                    <CheckIcon size={14} />
                  </span>
                )}
              </span>
              <span className="v2-clip-pick-name">{shortCharacterName(character.name)}</span>
            </button>
          );
        })}
      </div>
      {props.characters.length > PICKER_FOLDED && (
        <button
          type="button"
          className="v2-make-quiet-link v2-clip-more"
          aria-expanded={open}
          onClick={() => setOpen((value) => !value)}
        >
          {open ? "たたむ" : "もっと見る"}
        </button>
      )}
    </div>
  );
};

const ImagePicker = (props: {
  character: CharacterListItem | undefined;
  images: ClippableImage[] | null;
  failed: boolean;
  selected: string;
  onPick: (id: string) => void;
  onRetry: () => void;
}) => {
  const body = () => {
    if (!props.character) return <p className="v2-clip-lead">先にキャラを選んでください。</p>;
    if (props.failed)
      return <ErrorCard message="画像を読み込めませんでした。" onRetry={props.onRetry} />;
    if (props.images === null)
      return (
        <div role="status" aria-label="読み込んでいます" className="v2-make-tiles">
          {[0, 1, 2].map((key) => (
            <span key={key} className="v2-clip-image skeleton" />
          ))}
        </div>
      );
    if (props.images.length === 0)
      return (
        <div className="v2-clip-none">
          <p>
            この子の画像はまだありません。
            <br />
            トークで画像をもらうと、ここで使えます。
          </p>
          <Link
            to="/chat/$id"
            params={{ id: props.character.id }}
            className="v2-make-surface-button small"
          >
            <span>{props.character.name}と話す</span>
            <ArrowIcon size={18} />
          </Link>
        </div>
      );
    return (
      <ul className="v2-make-tiles" aria-label="もとにする画像">
        {props.images.map((image) => {
          const day = dayLabel(image.createdAt);
          const selected = props.selected === image.imageGenerationId;
          return (
            <li key={image.imageGenerationId} className="v2-clip-image-cell">
              <button
                type="button"
                aria-label={`この画像をもとにする ${day}`}
                aria-pressed={selected}
                className="v2-clip-image"
                onClick={() => props.onPick(image.imageGenerationId)}
              >
                <img src={image.imageUrl} alt="" loading="lazy" />
                {selected && (
                  <>
                    <span className="v2-clip-image-ring" aria-hidden="true" />
                    <span className="v2-clip-image-check" aria-hidden="true">
                      <CheckIcon size={18} />
                    </span>
                  </>
                )}
              </button>
              <span className="v2-clip-image-day">{day}</span>
            </li>
          );
        })}
      </ul>
    );
  };
  return (
    <div className="v2-clip-field">
      <div className="v2-clip-label-row">
        <h2 className="v2-clip-label">もとにする画像</h2>
        {props.character && !props.failed && props.images?.length !== 0 && (
          <span className="v2-clip-label-note">新しい順</span>
        )}
      </div>
      {body()}
    </div>
  );
};

const Subject = ({
  character,
  instruction,
  children,
}: {
  character: CharacterListItem;
  instruction: string;
  children: React.ReactNode;
}) => (
  <div className="v2-clip-subject">
    {children}
    <div className="v2-clip-subject-row">
      <Face id={character.id} name={character.name} avatar={character.avatar} />
      <span className="v2-make-row-text">
        <span className="v2-make-row-name">{character.name}</span>
        {instruction && <span className="v2-make-row-note">{instruction}</span>}
      </span>
    </div>
  </div>
);

const ToList = ({ primary, disabled }: { primary?: boolean; disabled?: boolean }) => {
  const className = primary
    ? "v2-make-primary v2-clip-grow"
    : "v2-make-surface-button v2-clip-to-list";
  if (disabled) {
    return (
      <button type="button" disabled className={className}>
        <span>一覧へ</span>
        <ArrowIcon size={primary ? 20 : 18} />
      </button>
    );
  }
  return (
    <Link to="/clips" className={className}>
      <span>一覧へ</span>
      <ArrowIcon size={primary ? 20 : 18} />
    </Link>
  );
};

const Making = ({ since, onStop }: { since: number; onStop: () => void }) => {
  const elapsedMs = useElapsed(since);
  const slow = elapsedMs >= CLIP_EXPECTED_MS;
  return (
    <div className="v2-clip-progress-block">
      <ClipProgressCard
        title={slow ? "まだつくっています" : "クリップをつくっています"}
        elapsedMs={elapsedMs}
        note={slow ? "このまま待てます。" : undefined}
        onStop={onStop}
      />
      <p className="v2-clip-hint">
        数分かかります。
        <br />
        この画面を閉じても、できあがると一覧に並びます。
      </p>
    </div>
  );
};

// つくっている・止めた・できあがりの画面
const ClipProgressView = ({
  character,
  imageUrl,
  instruction,
  phase,
  onStop,
  onRestart,
  onAgain,
  listReady,
}: {
  character: CharacterListItem;
  imageUrl: string | undefined;
  instruction: string;
  phase: Exclude<Phase, { kind: "form" }>;
  onStop: () => void;
  onRestart: () => void;
  onAgain: () => void;
  listReady: boolean;
}) => (
  <main className="v2-make">
    <ClipHeader />
    <div className={phase.kind === "done" ? "v2-clip-body done" : "v2-clip-body"}>
      {phase.kind === "done" && <h2 className="v2-clip-done-title">できました</h2>}
      <Subject character={character} instruction={instruction}>
        {phase.kind === "done" ? (
          <ClipPlayer
            url={phase.videoUrl}
            poster={imageUrl}
            label={`${character.name}のクリップ`}
            autoPlay
          />
        ) : (
          <div className="v2-clip-stage">{imageUrl && <img src={imageUrl} alt="" />}</div>
        )}
      </Subject>
      {phase.kind === "busy" && <Making since={phase.since} onStop={onStop} />}
      {phase.kind === "stopped" && <ClipStoppedCard onAgain={onRestart} />}
      {phase.kind === "done" ? (
        <div className="v2-clip-actions">
          <button type="button" className="v2-clip-quiet" onClick={onAgain}>
            もう 1 本つくる
          </button>
          <ToList primary />
        </div>
      ) : (
        <ToList disabled={!listReady} />
      )}
    </div>
  </main>
);

const FailureCard = ({
  failure,
  onRetry,
  onReselect,
}: {
  failure: Failure;
  onRetry: () => void;
  onReselect: () => void;
}) => {
  if (failure === "source") {
    return (
      <ErrorCard
        message="もとの画像が見つかりませんでした。"
        note="ほかの画像を選ぶと、つくれます。"
        actionLabel="画像を選び直す"
        onRetry={onReselect}
      />
    );
  }
  if (failure === "offline") {
    return (
      <ErrorCard
        message="オフラインです。"
        note={
          <>
            入れた内容は残っています。
            <br />
            つながったら、もう一度つくれます。
          </>
        }
        onRetry={onRetry}
      />
    );
  }
  return (
    <ErrorCard
      message="クリップをつくれませんでした。"
      note="入れた内容は残っています。"
      onRetry={onRetry}
    />
  );
};

export const ClipCreateScreen = ({ characters }: { characters: CharacterListItem[] }) => {
  const [characterId, setCharacterId] = useState("");
  const [images, setImages] = useState<ClippableImage[] | null>(null);
  const [imagesFailed, setImagesFailed] = useState(false);
  const [imagesKey, setImagesKey] = useState(0);
  const [imageId, setImageId] = useState("");
  const [instruction, setInstruction] = useState("");
  const [phase, setPhase] = useState<Phase>({ kind: "form" });
  const [failure, setFailure] = useState<Failure | null>(null);
  // 今の回。止めた後や次の回の後に届いた返事は、この札で見分ける
  const current = useRef<{ stopped: boolean } | null>(null);
  // 生成に失敗した回の id。作り直せたら一覧の失敗の知らせを閉じる
  const failedId = useRef<string | null>(null);
  // 描き直しの前の二度押しは state では防げない
  const starting = useRef(false);
  // 受付の応答が返るまでは一覧に行が無い。空の一覧へ先に出さない
  const [accepted, setAccepted] = useState(false);
  const character = characters.find((item) => item.id === characterId);
  const image = images?.find((item) => item.imageGenerationId === imageId);

  useEffect(() => {
    let alive = true;
    setImages(null);
    setImagesFailed(false);
    setImageId("");
    if (!characterId) return;
    void listClipImages({ data: characterId })
      .then((list) => alive && setImages(list))
      .catch(() => alive && setImagesFailed(true));
    // 前に選んだ子の画像が後から届いても、入れ替えない
    return () => {
      alive = false;
    };
  }, [characterId, imagesKey]);

  const busy = phase.kind === "busy";

  // busy が描かれたら見張りを解く（止めた直後の作り直しは通す）
  useEffect(() => {
    starting.current = false;
  }, [phase]);

  useClipPoll(phase.kind === "busy" && phase.clipId ? [phase.clipId] : [], (clipId, result) => {
    if (result.status === "ok" && result.videoUrl) {
      setPhase({ kind: "done", videoUrl: result.videoUrl });
    } else if (result.status === "canceled") {
      setPhase({ kind: "stopped" });
    } else {
      failedId.current = clipId;
      setFailure("failed");
      setPhase({ kind: "form" });
    }
  });

  const cancel = async (clipId: string, run: { stopped: boolean }, since: number) => {
    try {
      const { status } = await postClipAction(clipId, "cancel");
      // 先に出来上がっていた時は、次の問い合わせに任せる
      if (current.current === run && status === "canceled") setPhase({ kind: "stopped" });
    } catch {
      showToast({ text: "つくるのを止められませんでした。" });
      if (current.current !== run) return;
      run.stopped = false;
      setPhase({ kind: "busy", clipId, since });
    }
  };

  const start = () => {
    if (busy || !characterId || !imageId || starting.current) return;
    starting.current = true;
    const run = { stopped: false };
    const since = Date.now();
    current.current = run;
    setFailure(null);
    setAccepted(false);
    setPhase({ kind: "busy", clipId: null, since });
    void startClip({
      characterId,
      imageGenerationId: imageId,
      instruction: instruction.trim() || undefined,
    })
      .then(async (clipId) => {
        // 止めた回のあとに次の生成を始めている時は、前の受付で次の「一覧へ」を開かない
        if (current.current === run) setAccepted(true);
        const previous = failedId.current;
        failedId.current = null;
        if (previous) void postClipAction(previous, "dismiss").catch(() => {});
        if (run.stopped) {
          await cancel(clipId, run, since);
        } else if (current.current === run) {
          setPhase({ kind: "busy", clipId, since });
        }
      })
      .catch((error: unknown) => {
        if (current.current !== run || run.stopped) return;
        rememberStartFailure(error, (clipId) => {
          failedId.current = clipId;
        });
        setFailure(failureOf(error));
        setPhase({ kind: "form" });
      });
  };

  const stop = () => {
    const run = current.current;
    if (phase.kind !== "busy" || !run || run.stopped) return;
    run.stopped = true;
    // id が届く前は画面だけ先に止め、届いた所で start が止める
    if (phase.clipId) void cancel(phase.clipId, run, phase.since);
    else setPhase({ kind: "stopped" });
  };

  if (character && phase.kind !== "form") {
    return (
      <ClipProgressView
        character={character}
        imageUrl={image?.imageUrl}
        instruction={instruction.trim()}
        phase={phase}
        onStop={stop}
        onRestart={start}
        listReady={listReadyFor(accepted, phase)}
        onAgain={() => {
          current.current = null;
          setPhase({ kind: "form" });
          setImageId("");
          setInstruction("");
        }}
      />
    );
  }

  const ready = Boolean(characterId && imageId);
  return (
    <main className="v2-make">
      <ClipHeader />
      <div className="v2-clip-body form">
        <p className="v2-clip-lead">
          トークで届いた画像が、
          <br />
          短いクリップになります。
        </p>
        <CharacterPicker
          characters={characters}
          value={characterId}
          onPick={(id) => {
            setFailure(null);
            current.current = null;
            setCharacterId(id);
          }}
        />
        <ImagePicker
          character={character}
          images={images}
          failed={imagesFailed}
          selected={imageId}
          onPick={(id) => {
            setFailure(null);
            current.current = null;
            setImageId(id);
          }}
          onRetry={() => setImagesKey((key) => key + 1)}
        />
        <div className="v2-clip-field">
          <label htmlFor="clip-motion" className="v2-clip-label">
            動きの指定（任意）
          </label>
          <input
            id="clip-motion"
            type="text"
            className="v2-clip-input"
            value={instruction}
            onChange={(event) => setInstruction(event.target.value)}
            maxLength={400}
            placeholder="例: ゆっくり振り向く、微笑む"
          />
          <div className="v2-clip-hint">空のままなら、元の画像の雰囲気のまま動きます。</div>
        </div>
        {failure && (
          <FailureCard
            failure={failure}
            onRetry={start}
            onReselect={() => {
              setFailure(null);
              current.current = null;
              setImagesKey((key) => key + 1);
            }}
          />
        )}
        <div className="v2-clip-submit">
          {!ready && <p className="v2-clip-hint center">キャラと画像を選ぶと、つくれます。</p>}
          <button type="button" className="v2-make-primary" onClick={start} disabled={!ready}>
            <span>クリップをつくる</span>
          </button>
        </div>
      </div>
    </main>
  );
};
