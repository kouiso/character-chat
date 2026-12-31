// 始まり方を選ぶシート（板 Start）。その子に用意された始まり方 2〜3 個と
// 「ふつうに話しかける」と「自分で決める」を並べ、選んだ始め方で会話を始める。
// 文言は板と WORDING.md のまま。状態は板の 9 つ:
// 開いた時 / 自分で決めるを開いた時 / 自由に書くを選んだ時 / 立場を書かずに進もうとした時 /
// 読み込んでいる時 / 読み込めなかった時 / 用意した始まり方が無い子の時 /
// 話すを押したあと / 話し始められなかった時。
import { useCallback, useEffect, useState } from "react";
import { z } from "zod";

import { shortCharacterName } from "../lib/character-name";
import { CONVERSATION_RELATION_MAX } from "../lib/conversation-meta";
import { TalkSheet } from "./talk-sheet";

export type StartChoice =
  | { kind: "plain" }
  | { kind: "opening"; scene: string; relation: string }
  | {
      kind: "custom";
      position: string | null;
      lead: "user" | "character" | null;
      attitude: string | null;
    };

const openingsResponseSchema = z.object({
  openings: z.array(z.object({ scene: z.string(), relation: z.string() })),
});

type Opening = z.infer<typeof openingsResponseSchema>["openings"][number];

// 始まり方の生成はモデルを呼ぶ（課金）。同じ子のシートを開き直すたびに作り直さないよう、
// 画面を開いている間は読めた物（読んでいる途中の物も）を使い回す。失敗した時だけ捨てて、
// 「もう一度」で作り直せるようにする。
const openingsCache = new Map<string, Promise<Opening[]>>();

class OpeningsLoadError extends Error {}

const loadOpenings = async (characterId: string): Promise<Opening[]> => {
  const response = await fetch(`/api/characters/${characterId}/openings`, { method: "POST" });
  if (!response.ok) throw new OpeningsLoadError();
  // 形の崩れた答えは「読み込めなかった」に倒す（黙って空にすると、用意が無い子と見分けがつかない）。
  const parsed = openingsResponseSchema.safeParse(await response.json());
  if (!parsed.success) throw new OpeningsLoadError();
  return parsed.data.openings;
};

export const sharedOpenings = (characterId: string): Promise<Opening[]> => {
  const cached = openingsCache.get(characterId);
  if (cached) return cached;
  const loading = loadOpenings(characterId);
  openingsCache.set(characterId, loading);
  loading.catch(() => openingsCache.delete(characterId));
  return loading;
};
// 編集で始まり方を直した子は、次に開いた時に読み直す。
export const forgetOpenings = (characterId: string): void => {
  openingsCache.delete(characterId);
};

// 試験は子ごとに違う答えを返すので、前の試験で読めた物を持ち越さないよう捨てる口を出す。
export const clearOpeningsCache = (): void => openingsCache.clear();

// 選んだ始まり方を、初手の生成へ渡す一文へ畳む。カッコ書きの場面書きは
// キャラチャットの約束事で、履歴に残るので後のターンにも場面が効く。
// ふつうに話しかける・自分で決めて何も入れなかった時は文を組まず、
// 自分で書いて始める（null）。
export const composeStartText = (choice: StartChoice): string | null => {
  if (choice.kind === "plain") return null;
  if (choice.kind === "opening") {
    // 編集で足した始まり方には、ふたりの関係が無い
    return choice.relation
      ? `（${choice.scene}。ふたりの関係は${choice.relation}）`
      : `（${choice.scene}）`;
  }
  const parts: string[] = [];
  if (choice.position !== null) parts.push(`わたしの立場は${choice.position}`);
  if (choice.lead === "user") parts.push("この場はわたしが主導");
  if (choice.lead === "character") parts.push("この場はあなたが主導");
  if (choice.attitude !== null) parts.push(`この場でのあなたの態度は${choice.attitude}`);
  return parts.length === 0 ? null : `（${parts.join("。")}）`;
};

// 「ふたりの関係」の最初の値。場面の関係か、自分で決めた立場を、書いたまま使う。
export const relationFromStart = (choice: StartChoice): string => {
  const picked =
    choice.kind === "opening"
      ? choice.relation
      : choice.kind === "custom"
        ? (choice.position ?? "")
        : "";
  return picked.slice(0, CONVERSATION_RELATION_MAX);
};

type LoadState =
  | { phase: "loading" }
  | { phase: "error" }
  | { phase: "ready"; openings: Opening[] };

// 板の語のまま。立場の選択肢。
const FREE_POSITION_MAX = 40;

const POSITIONS = ["おまかせ", "王様", "社長", "先輩", "ご主人さま", "自由に書く"] as const;
const LEADS = [
  { value: null, label: "おまかせ" },
  { value: "user", label: "あなたが主導" },
  { value: "character", label: "ひなたが主導" },
] as const;
const ATTITUDES = [
  "性格はそのまま",
  "おまかせ",
  "甘々",
  "ツンデレ",
  "そっけない",
  "強気",
  "受け身",
  "従順",
] as const;

export const StartSheet = ({
  characterId,
  characterName,
  onStart,
  onClose,
}: {
  characterId: string;
  characterName: string;
  // 始める処理は親が持つ。失敗した時は false を返し、シートは失敗の状態に写る。
  onStart: (choice: StartChoice) => Promise<boolean>;
  onClose: () => void;
}) => {
  const [load, setLoad] = useState<LoadState>({ phase: "loading" });
  const [selected, setSelected] = useState<StartChoice>({ kind: "plain" });
  const [customOpen, setCustomOpen] = useState(false);
  const [position, setPosition] = useState<string | null>(null);
  const [freePosition, setFreePosition] = useState("");
  const [lead, setLead] = useState<"user" | "character" | null>(null);
  const [attitude, setAttitude] = useState<string | null>(null);
  const [positionError, setPositionError] = useState(false);
  const [starting, setStarting] = useState(false);
  const [startFailed, setStartFailed] = useState<"offline" | "error" | null>(null);

  const showOpenings = useCallback((openings: Opening[]) => {
    setLoad({ phase: "ready", openings });
    // 板 Start「開いた時」は最初の場面が選ばれた状態で開く。
    const first = openings[0];
    if (first) setSelected({ kind: "opening", scene: first.scene, relation: first.relation });
  }, []);

  const fetchOpenings = useCallback(async () => {
    setLoad({ phase: "loading" });
    try {
      showOpenings(await sharedOpenings(characterId));
    } catch {
      setLoad({ phase: "error" });
    }
  }, [characterId, showOpenings]);

  useEffect(() => {
    void fetchOpenings();
  }, [fetchOpenings]);

  const resolveChoice = (): StartChoice | null => {
    if (!customOpen) return selected;
    if (position === "自由に書く" && freePosition.trim().length === 0) return null;
    const resolvedPosition =
      position === null || position === "おまかせ"
        ? null
        : position === "自由に書く"
          ? freePosition.trim()
          : position;
    return {
      kind: "custom",
      position: resolvedPosition,
      lead,
      attitude:
        attitude === null || attitude === "おまかせ" || attitude === "性格はそのまま"
          ? null
          : attitude,
    };
  };

  const handleStart = async () => {
    const choice = resolveChoice();
    if (choice === null) {
      // 板 Start「立場を書かずに進もうとした時」。
      setPositionError(true);
      return;
    }
    setPositionError(false);
    setStartFailed(null);
    setStarting(true);
    try {
      const ok = await onStart(choice);
      if (!ok) setStartFailed(navigator.onLine === false ? "offline" : "error");
    } catch {
      setStartFailed(navigator.onLine === false ? "offline" : "error");
    } finally {
      setStarting(false);
    }
  };

  return (
    <TalkSheet title="始まり方を選ぶ" onClose={onClose}>
      {load.phase === "loading" && <p role="status">読み込んでいます</p>}
      {load.phase === "error" && (
        <div role="alert">
          <p>始まり方を読み込めませんでした。</p>
          <button type="button" onClick={() => void fetchOpenings()}>
            もう一度
          </button>
        </div>
      )}
      {load.phase === "ready" && (
        <div className="v2-start-body">
          {/* 送っている間と始められなかった後は選び直せないようにする。送った受付が残るので、
              違う文を送ると二重の受付になる。「もう一度」は同じ受付を送り直し、選び直しは閉じて
              トークの「入力に戻す」から（受付の取り下げを部屋に確かめてから）始める。 */}
          <fieldset className="v2-start-choices" disabled={starting || startFailed !== null}>
            {load.openings.map((opening) => (
              <button
                key={`${opening.scene}:${opening.relation}`}
                type="button"
                className="v2-start-card"
                aria-pressed={selected.kind === "opening" && selected.scene === opening.scene}
                onClick={() => {
                  setSelected({
                    kind: "opening",
                    scene: opening.scene,
                    relation: opening.relation,
                  });
                  setCustomOpen(false);
                }}
              >
                <span className="v2-start-card-title">{opening.scene}</span>
                {opening.relation && (
                  <span className="v2-start-card-note">ふたりの関係　{opening.relation}</span>
                )}
              </button>
            ))}
            <button
              type="button"
              className="v2-start-card"
              aria-pressed={selected.kind === "plain" && !customOpen}
              onClick={() => {
                setSelected({ kind: "plain" });
                setCustomOpen(false);
              }}
            >
              <span className="v2-start-card-title">ふつうに話しかける</span>
              <span className="v2-start-card-note">関係は決めずに。あとから決められます</span>
            </button>
            <button
              type="button"
              className="v2-start-card"
              aria-expanded={customOpen}
              onClick={() => {
                setCustomOpen((open) => !open);
                setSelected({ kind: "plain" });
              }}
            >
              <span className="v2-start-card-title">自分で決める</span>
              <span className="v2-start-card-note">立場・主導・態度</span>
            </button>
            {customOpen && (
              <CustomStartPanel
                characterName={characterName}
                position={position}
                freePosition={freePosition}
                positionError={positionError}
                lead={lead}
                attitude={attitude}
                onPosition={(next) => {
                  setPosition((current) => (current === next ? null : next));
                  setPositionError(false);
                }}
                onFreePosition={(value) => {
                  setFreePosition(value);
                  setPositionError(false);
                }}
                onLead={(next) => setLead((current) => (current === next ? null : next))}
                onAttitude={(next) => setAttitude((current) => (current === next ? null : next))}
              />
            )}
          </fieldset>
          {startFailed !== null && (
            <div role="alert">
              {startFailed === "offline" ? (
                <p>
                  オフラインです。入れた内容は残っています。つながったら、もう一度始められます。
                </p>
              ) : (
                <p>会話を始められませんでした。入れた内容は残っています。</p>
              )}
            </div>
          )}
          <button
            type="button"
            className="v2-start-submit"
            disabled={starting}
            onClick={() => void handleStart()}
          >
            {submitLabel(starting, startFailed !== null, customOpen)}
          </button>
        </div>
      )}
    </TalkSheet>
  );
};

// 送りのボタンの文（板 Start の状態ごと）。
const submitLabel = (starting: boolean, failed: boolean, customOpen: boolean): string => {
  if (starting) return "始めています";
  if (failed) return "もう一度";
  return customOpen ? "これで話す" : "話す";
};

// 「自分で決める」の段（板 Start の立場・主導・態度）。シート本体から切り出して
// それぞれの複雑さを板の段ごとに閉じ込める。
const CustomStartPanel = ({
  characterName,
  position,
  freePosition,
  positionError,
  lead,
  attitude,
  onPosition,
  onFreePosition,
  onLead,
  onAttitude,
}: {
  characterName: string;
  position: string | null;
  freePosition: string;
  positionError: boolean;
  lead: "user" | "character" | null;
  attitude: string | null;
  onPosition: (next: string) => void;
  onFreePosition: (value: string) => void;
  onLead: (next: "user" | "character" | null) => void;
  onAttitude: (next: string) => void;
}) => (
  <div className="v2-start-custom">
    <fieldset className="v2-start-field">
      <legend>あなたの立場</legend>
      {POSITIONS.map((item) => (
        <button
          key={item}
          type="button"
          className="v2-start-chip"
          aria-pressed={position === item}
          onClick={() => onPosition(item)}
        >
          {item}
        </button>
      ))}
      {position === "自由に書く" && (
        <input
          aria-label="立場を自由に書く"
          // 立場は短い名詞。畳んだ初手がメッセージの上限を超えて送れなくならないよう抑える。
          maxLength={FREE_POSITION_MAX}
          value={freePosition}
          onChange={(event) => onFreePosition(event.target.value)}
        />
      )}
      {positionError && <p role="alert">立場を書くか、ほかの立場を選んでください。</p>}
    </fieldset>
    <fieldset className="v2-start-field">
      <legend>この場の主導</legend>
      {LEADS.map((item) => (
        <button
          key={item.label}
          type="button"
          className="v2-start-chip"
          aria-pressed={lead === item.value}
          onClick={() => onLead(item.value)}
        >
          {item.value === "character" ? `${shortCharacterName(characterName)}が主導` : item.label}
        </button>
      ))}
    </fieldset>
    <fieldset className="v2-start-field">
      <legend>この場での{characterName}の態度</legend>
      {ATTITUDES.map((item) => (
        <button
          key={item}
          type="button"
          className="v2-start-chip"
          aria-pressed={attitude === item}
          onClick={() => onAttitude(item)}
        >
          {item}
        </button>
      ))}
    </fieldset>
  </div>
);
