import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";

import { ChevronLeft } from "lucide-react";

import { Dialog, DialogContent, DialogTitle } from "@/component/ui/dialog";
import { ApiResponseError } from "@/lib/api";
import {
  clearCharacterDraft,
  createEmptyCharacterDraft,
  hasCharacterDraftContent,
  readCharacterDraft,
  writeCharacterDraft,
  type AutoDraft,
} from "@/lib/character-draft";
import {
  generateCharacter,
  type CharacterSelections,
  type GeneratedCharacter,
} from "@/lib/character-generator";
import { createLogger } from "@/lib/logger";
import { cn } from "@/lib/utils";
import { useSettingsStore } from "@/store/settings-store";

import { OuCreateAuto } from "./ou-create-auto";
import { OuCreateEntry } from "./ou-create-entry";
import { OuCreatePreview } from "./ou-create-preview";
import { OuCreateScenario } from "./ou-create-scenario";
import {
  WizardStep1,
  WizardStep2,
  ctaPrimaryClass,
  wizardOutlineButtonClass,
} from "./wizard-steps";

type FlowStep =
  | "entry"
  | "auto"
  | "scenario"
  | "wizard-step1"
  | "wizard-step2"
  | "generating"
  | "preview"
  | "error";

// 保存できたら作ったキャラの id を返す。返した id は画面を閉じた後に onCreated へ渡す。
type SaveHandler = (result: GeneratedCharacter) => void | string | Promise<void | string>;

interface CreateFlowProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSaveDirectly: SaveHandler;
  onEditAndSave: SaveHandler;
  // 閉じる操作は開く前の画面へ戻る移動を伴うので、会話への移動は必ず閉じた後に行う
  onCreated?: (characterId: string) => void;
  // 素材管理から選んで来た画像。開いた時点でアップロード側に寄せる（#823）
  initialUploadedImage?: string | null;
}

interface GenerateRequest {
  selections: CharacterSelections;
  situation: string;
  details: string;
}

const initialSelections: CharacterSelections = {
  types: [],
  relations: [],
  personalities: [],
  bodyTypes: [],
  freeText: "",
};

const logger = createLogger("create-flow");

// 生成中の段階（design C-1 : SSEで項目ごとに届く の見立て）
const genStages = ["なまえ", "性格・見た目", "シナリオ", "はじまりのひと言"] as const;

const stepTitle: Record<FlowStep, string> = {
  entry: "あたらしい相手をつくる",
  auto: "おまかせでつくる",
  scenario: "シナリオからつくる",
  "wizard-step1": "あたらしい相手",
  "wizard-step2": "あたらしい相手",
  generating: "組み立てています",
  preview: "できあがり",
  error: "あたらしい相手",
};

// ── 生成中（C-1）: 顔を並行で描きつつ本文を段階的に見せる ─────────────────
const GeneratingView = ({ stageIndex }: { stageIndex: number }) => (
  <div className="space-y-4">
    <div className="relative grid aspect-[4/3] w-full place-items-center overflow-hidden rounded-[20px] border border-[var(--hairline)] bg-[linear-gradient(160deg,var(--ink),var(--night))]">
      <div className="flex flex-col items-center">
        <span className="h-9 w-9 animate-spin rounded-full border-2 border-[var(--lamp-22)] border-t-[var(--lamp)]" />
        <p className="mt-3 font-sans-ui text-[12px] text-[var(--dim)]">
          顔を描いています…（本文と並行）
        </p>
      </div>
    </div>
    <div className="space-y-3.5 rounded-[18px] border border-[var(--hairline)] bg-[var(--veil)] p-4">
      {genStages.map((label, i) => {
        const done = i < stageIndex;
        const current = i === stageIndex;
        return (
          <div key={label} className="space-y-1.5">
            <p
              className={cn(
                "font-sans-ui text-[11px] tracking-[0.18em]",
                done || current ? "text-[var(--lamp)]" : "text-[var(--ghost)]",
              )}
            >
              {label}
              {done ? " ✓" : ""}
            </p>
            {current ? (
              <span className="inline-flex items-center gap-2 font-sans-ui text-[12.5px] text-[var(--dim)]">
                <span className="h-3.5 w-3.5 animate-spin rounded-full border-[1.5px] border-[var(--lamp-22)] border-t-[var(--lamp)]" />
                書き起こしています…
              </span>
            ) : (
              <div className="space-y-1.5">
                <span
                  className={cn(
                    "block h-2.5 rounded-full",
                    done ? "bg-[var(--lamp-14)]" : "animate-pulse bg-[var(--hairline)]",
                  )}
                />
                {done && <span className="block h-2.5 w-3/4 rounded-full bg-[var(--lamp-10)]" />}
              </div>
            )}
          </div>
        );
      })}
    </div>
    <p className="text-center font-sans-ui text-[11.5px] text-[var(--ghost)]">
      できた部分から読めます ・ 中断しても入力は残ります
    </p>
  </div>
);

// ── 失敗（C-2）: 世界観のことばで伝え、入力は保持したまま再試行 ───────────
const ErrorView = ({
  onRetry,
  onBackToEntry,
}: {
  onRetry: () => void;
  onBackToEntry: () => void;
}) => (
  <div className="space-y-3 rounded-[18px] border border-[var(--warn-border)] bg-[var(--warn-bg)] p-5">
    <p className="font-narrative text-[17px] font-medium text-[var(--text)]">
      うまく組み立てられませんでした
    </p>
    <p className="font-sans-ui text-[13px] leading-7 text-[var(--warn-text)]">
      選んだ条件と入力はそのまま残っています。少し待ってからもう一度お試しください。
    </p>
    <div className="flex gap-2.5">
      <button type="button" onClick={onRetry} className={cn(ctaPrimaryClass, "h-11 flex-1")}>
        ↻ もう一度
      </button>
      <button
        type="button"
        onClick={onBackToEntry}
        className={cn(wizardOutlineButtonClass, "flex-1 py-2.5")}
      >
        条件を少し変える
      </button>
    </div>
  </div>
);

const FlowNotices = ({
  storageError,
  saveError,
  regenerateError,
  isSaving,
}: {
  storageError: boolean;
  // 文字列の時はサーバが返した拒否理由をそのまま出す（未成年判定など）。
  saveError: boolean | string;
  regenerateError: boolean;
  isSaving: boolean;
}) => (
  <>
    {storageError && (
      <p role="alert" className="text-sm text-[var(--warn-text)]">
        この端末に下書きを保存できません。画面を閉じる前に保存してください。
      </p>
    )}
    {saveError && (
      <p role="alert" className="text-sm text-[var(--warn-text)]">
        {typeof saveError === "string"
          ? saveError
          : "保存できませんでした。内容は残っています。もう一度保存してください。"}
      </p>
    )}
    {regenerateError && (
      <p role="alert" className="text-sm text-[var(--warn-text)]">
        作り直せませんでした。今の内容は残っています。
      </p>
    )}
    {isSaving && (
      <p role="status" className="text-sm text-[var(--dim)]">
        保存しています…
      </p>
    )}
  </>
);

export const CreateFlow = ({
  open,
  onOpenChange,
  onSaveDirectly,
  onEditAndSave,
  onCreated,
  initialUploadedImage,
}: CreateFlowProps) => {
  const model = useSettingsStore((s) => s.model);
  const [draft] = useState(() => readCharacterDraft() ?? createEmptyCharacterDraft());
  const [step, setStep] = useState<FlowStep>(draft.step);
  const [selections, setSelections] = useState<CharacterSelections>(draft.selections);
  const [situation, setSituation] = useState(draft.situation);
  const [details, setDetails] = useState(draft.details);
  const [imageMode, setImageMode] = useState<"ai" | "upload">(draft.imageMode);
  const [uploadedImageDataUrl, setUploadedImageDataUrl] = useState<string | null>(
    draft.uploadedImageDataUrl,
  );
  const [result, setResult] = useState<GeneratedCharacter | null>(draft.result);
  const [lastRequest, setLastRequest] = useState<GenerateRequest | null>(draft.lastRequest);
  const [stageIndex, setStageIndex] = useState(0);
  const [isRegenerating, setIsRegenerating] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [saveError, setSaveError] = useState<boolean | string>(false);
  const [regenerateError, setRegenerateError] = useState(false);
  const [storageError, setStorageError] = useState(false);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [autoDraft, setAutoDraft] = useState<AutoDraft>(draft.autoDraft);
  const [scenarioText, setScenarioText] = useState(draft.scenarioText);
  const generationId = useRef(0);
  const saving = useRef(false);
  const [autoInput, setAutoInput] = useState<{ selections: CharacterSelections; details: string }>({
    selections: initialSelections,
    details: "",
  });

  // 画面を移る操作と同じ同期処理で確認を戻す。passive effect へ寄せると、
  // 描画を見て押した 1 回目より後に取り消しが走って確認だけが消えることがある。
  const changeStep = useCallback<typeof setStep>((next) => {
    setConfirmDiscard(false);
    setStep(next);
  }, []);

  const reset = () => {
    generationId.current += 1;
    changeStep("entry");
    setSelections(initialSelections);
    setSituation("");
    setDetails("");
    setImageMode("ai");
    setUploadedImageDataUrl(null);
    setResult(null);
    setLastRequest(null);
    setStageIndex(0);
    setIsRegenerating(false);
    setAutoInput({ selections: initialSelections, details: "" });
    setAutoDraft({ relation: null, answer: "", hint: "" });
    setScenarioText("");
    setSaveError(false);
    setRegenerateError(false);
  };

  useEffect(() => {
    const snapshot = {
      version: 1 as const,
      step: step === "generating" || step === "error" ? ("entry" as const) : step,
      selections,
      situation,
      details,
      imageMode,
      uploadedImageDataUrl,
      result,
      lastRequest,
      autoDraft,
      scenarioText,
    };
    // 何も入力していない時は失うものが無いので、消せなくても警告せん
    const hasContent = hasCharacterDraftContent(snapshot);
    const stored = hasContent ? writeCharacterDraft(snapshot) : clearCharacterDraft();
    setStorageError(hasContent && !stored);
  }, [
    step,
    selections,
    situation,
    details,
    imageMode,
    uploadedImageDataUrl,
    result,
    lastRequest,
    autoDraft,
    scenarioText,
  ]);

  useEffect(
    () => () => {
      generationId.current += 1;
    },
    [],
  );

  useEffect(() => {
    if (!open) {
      generationId.current += 1;
      changeStep((previous) => (previous === "generating" ? "entry" : previous));
      setIsRegenerating(false);
    }
  }, [open, changeStep]);

  // 素材管理から画像を持って開かれたら、アップロード側に寄せた状態で始める（#823）。
  // CreateFlow は常時マウントされ open で開閉するので、useState の初期値では
  // 2回目以降の「この素材でつくる」に反映されん。
  // 下書きが別の顔のプレビューのままやと、選んだ画像が表に出ず黙って下書きへ混ざるので、作り始めの画面へ戻す。
  // 同じ素材で作ったプレビューなら（履歴で戻って開き直した等）そのまま出す。
  const resultRef = useRef(result);
  useEffect(() => {
    resultRef.current = result;
  }, [result]);
  useEffect(() => {
    if (!open || !initialUploadedImage) return;
    setImageMode("upload");
    setUploadedImageDataUrl(initialUploadedImage);
    if (resultRef.current?.avatar !== initialUploadedImage) {
      changeStep((previous) => (previous === "preview" ? "entry" : previous));
    }
  }, [open, initialUploadedImage, changeStep]);

  useEffect(() => {
    if (step !== "generating") return undefined;
    setStageIndex(0);
    const id = window.setInterval(
      () => setStageIndex((v) => Math.min(v + 1, genStages.length - 1)),
      900,
    );
    return () => window.clearInterval(id);
  }, [step]);

  // プレビューの通知と作り直し中の状態はその時のプレビューにしか当てはまらん。
  // 離れた後や別の生成を始めた後に残すと、新しいプレビューで嘘の通知を出したり、
  // 終わらん作り直しが保存を塞いだりする。
  const clearPreviewState = () => {
    setIsRegenerating(false);
    setRegenerateError(false);
    setSaveError(false);
  };

  const leavePreview = () => {
    generationId.current += 1;
    clearPreviewState();
    changeStep("entry");
  };

  const runGenerate = async (request: GenerateRequest) => {
    const requestId = ++generationId.current;
    clearPreviewState();
    setLastRequest(request);
    changeStep("generating");
    try {
      const generated = await generateCharacter({ ...request, model });
      if (requestId !== generationId.current) return;
      if (imageMode === "upload" && uploadedImageDataUrl) generated.avatar = uploadedImageDataUrl;
      setResult(generated);
      changeStep("preview");
    } catch {
      if (requestId !== generationId.current) return;
      // design原則: 「モデル/API/429」等の技術語はユーザーに見せない
      changeStep("error");
    }
  };

  // 作り直しは 2 種あるが、「今の依頼か」の確かめと通知の扱いは 1 か所に置く。
  // 書き漏らすと、離れた後に届いた結果が新しいプレビューを汚す。
  const regenerate = async (
    feedback: string,
    apply: (generated: GeneratedCharacter, current: GeneratedCharacter) => GeneratedCharacter,
  ) => {
    if (!result || !lastRequest) return;
    const current = result;
    const requestId = ++generationId.current;
    const isCurrent = () => requestId === generationId.current;
    setIsRegenerating(true);
    setRegenerateError(false);
    try {
      const generated = await generateCharacter({
        ...lastRequest,
        model,
        previousResult: current,
        feedback,
      });
      if (isCurrent()) setResult(apply(generated, current));
    } catch {
      // エラー画面へ送るとプレビューへ戻る道が無く、生成済みの内容を失う
      if (isCurrent()) setRegenerateError(true);
    } finally {
      if (isCurrent()) setIsRegenerating(false);
    }
  };

  const regenerateFull = (feedback: string) => regenerate(feedback, (generated) => generated);

  const regenerateFace = () =>
    regenerate(
      "顔立ち・見た目の印象だけ作り直して。名前・性格・シナリオは変えないで",
      (generated, current) => ({ ...current, avatar: generated.avatar }),
    );

  const savePreview = async (handler: SaveHandler) => {
    if (!result || saving.current || isRegenerating) return;
    saving.current = true;
    setIsSaving(true);
    setSaveError(false);
    let createdId: string | void;
    try {
      createdId = await handler(result);
    } catch (error) {
      // サーバが理由を返した時はそのまま出す（未成年判定・内容拒否）。
      setSaveError(error instanceof ApiResponseError && error.reason ? error.reason : true);
      return;
    } finally {
      saving.current = false;
      setIsSaving(false);
    }
    // ここから先は保存済み。失敗扱いにすると内容が残り、再試行で二重に作られる。
    reset();
    setStorageError(!clearCharacterDraft());
    try {
      onOpenChange(false);
      if (typeof createdId === "string") onCreated?.(createdId);
    } catch (error) {
      logger.error("failed to leave the create flow after saving", error);
    }
  };

  const discardDraft = () => {
    if (!confirmDiscard) {
      setConfirmDiscard(true);
      return;
    }
    reset();
  };

  // ヘッダーの戻る先（無い画面は閉じる）
  const backTarget: Partial<Record<FlowStep, () => void>> = {
    entry: () => onOpenChange(false),
    auto: () => changeStep("entry"),
    scenario: () => changeStep("entry"),
    "wizard-step1": () => changeStep("entry"),
    "wizard-step2": () => changeStep("wizard-step1"),
    preview: leavePreview,
    error: () => changeStep("entry"),
  };
  const onBack = backTarget[step];

  const headerRight: Partial<Record<FlowStep, ReactNode>> = {
    auto: (
      <button
        type="button"
        onClick={() => void runGenerate({ ...autoInput, situation: "おまかせ" })}
        className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-md px-3 font-sans-ui text-[13px] tracking-[0.06em] text-[var(--lamp)]"
      >
        もう作って
      </button>
    ),
    generating: (
      <button
        type="button"
        onClick={() => {
          generationId.current += 1;
          changeStep("entry");
        }}
        className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-md px-3 font-sans-ui text-[13px] text-[var(--dim)] hover:text-[var(--lamp)]"
      >
        中断
      </button>
    ),
    // A-4: 細かく編集はヘッダー右の小さなリンクで表現し、下部CTAは主導線1本に絞る
    preview: result ? (
      <button
        type="button"
        disabled={isSaving || isRegenerating}
        onClick={() => void savePreview(onEditAndSave)}
        className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-md px-3 font-sans-ui text-[13px] text-[var(--dim)] hover:text-[var(--lamp)]"
      >
        細かく編集
      </button>
    ) : undefined,
  };

  const renderStep = (): ReactNode => {
    switch (step) {
      case "entry":
        return (
          <OuCreateEntry
            onSelectAuto={() => changeStep("auto")}
            onSelectScenario={() => changeStep("scenario")}
            onSelectWizard={() => changeStep("wizard-step1")}
          />
        );
      case "auto":
        return (
          <OuCreateAuto
            onInputChange={setAutoInput}
            initialDraft={autoDraft}
            onDraftChange={setAutoDraft}
            onGenerate={({ selections: s, details: d }) =>
              void runGenerate({ selections: s, details: d, situation: "おまかせ" })
            }
          />
        );
      case "scenario":
        return (
          <OuCreateScenario
            initialText={scenarioText}
            onTextChange={setScenarioText}
            onGenerate={(input) => void runGenerate({ selections: initialSelections, ...input })}
          />
        );
      case "wizard-step1":
        return (
          <WizardStep1
            selections={selections}
            onUpdate={(patch) => setSelections((prev) => ({ ...prev, ...patch }))}
            onNext={() => changeStep("wizard-step2")}
          />
        );
      case "wizard-step2":
        return (
          <WizardStep2
            situation={situation}
            details={details}
            imageMode={imageMode}
            uploadedImageDataUrl={uploadedImageDataUrl}
            onImageModeChange={(mode) => {
              setImageMode(mode);
              if (mode === "ai") setUploadedImageDataUrl(null);
            }}
            onUploadedImageChange={setUploadedImageDataUrl}
            onSituationChange={setSituation}
            onDetailsChange={setDetails}
            onBack={() => changeStep("wizard-step1")}
            onGenerate={() => void runGenerate({ selections, situation, details })}
            isGenerating={false}
          />
        );
      case "generating":
        return <GeneratingView stageIndex={stageIndex} />;
      case "error":
        return (
          <ErrorView
            onRetry={() => lastRequest && void runGenerate(lastRequest)}
            onBackToEntry={() => changeStep("entry")}
          />
        );
      case "preview":
        return result ? (
          <OuCreatePreview
            result={result}
            onRegenerateFull={(fb) => void regenerateFull(fb)}
            onRegenerateFace={() => void regenerateFace()}
            onManualAvatarOverride={(avatar) =>
              setResult((prev) => (prev ? { ...prev, avatar } : prev))
            }
            onSaveDirectly={() => void savePreview(onSaveDirectly)}
            onBack={leavePreview}
            isRegenerating={isRegenerating}
          />
        ) : null;
      default:
        return null;
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(isOpen) => {
        if (saving.current) return;
        if (!isOpen) {
          generationId.current += 1;
          if (step === "generating") changeStep("entry");
        }
        onOpenChange(isOpen);
      }}
    >
      <DialogContent
        showCloseButton={false}
        className="dark create-flow-panel flex max-h-[90vh] flex-col overflow-visible border-[var(--hairline)] p-5 sm:max-w-lg"
      >
        {/* design 1a/1b/1c 共通の「燈」演出。ヘッダー裏で明滅する暖色グロー */}
        <span
          aria-hidden="true"
          className="create-flow-lamp-glow pointer-events-none absolute -top-24 left-1/2 -z-10 h-[220px] w-[300px] -translate-x-1/2 rounded-full bg-[radial-gradient(closest-side,_var(--lamp-22),_transparent_72%)]"
        />
        {/* 画面ごとのヘッダー（戻る・タイトル・右アクション） */}
        <div className="grid shrink-0 grid-cols-[2.5rem_1fr_auto] items-center gap-1">
          {onBack ? (
            <button
              type="button"
              onClick={onBack}
              disabled={isSaving}
              aria-label="もどる"
              className="grid h-11 w-11 min-h-[44px] min-w-[44px] place-items-center rounded-full text-[var(--dim)] hover:bg-[var(--lamp-7)] hover:text-[var(--lamp)]"
            >
              <ChevronLeft className="h-5 w-5" />
            </button>
          ) : (
            <span />
          )}
          <DialogTitle className="text-center font-narrative text-[17px] font-medium tracking-[0.08em] text-[var(--text)]">
            {stepTitle[step]}
          </DialogTitle>
          <div className="min-w-[2.5rem] pr-1 text-right">{headerRight[step] ?? null}</div>
        </div>

        {/* スクロールはこのコンテナだけに適用し、DialogContent 自体は overflow-visible のまま
            グロー演出（-top-24 の絶対配置）をクリップしない */}
        <FlowNotices
          storageError={storageError}
          saveError={saveError}
          regenerateError={regenerateError && step === "preview"}
          isSaving={isSaving}
        />
        <div className="mt-1 min-h-0 min-w-0 flex-1 overflow-y-auto">
          <fieldset disabled={isSaving} className="min-w-0">
            {renderStep()}
          </fieldset>
        </div>
        <div className="flex shrink-0 items-center justify-between gap-3 border-t border-[var(--hairline)] pt-3 font-sans-ui text-xs text-[var(--dim)]">
          <span>
            {storageError
              ? "下書きは画面内に保持されています"
              : "下書きはこの端末に自動保存されます"}
          </span>
          <button
            type="button"
            disabled={isSaving}
            onClick={discardDraft}
            className="min-h-11 shrink-0 text-[var(--lamp)] disabled:opacity-50"
          >
            {confirmDiscard ? "本当に破棄する" : "下書きを破棄"}
          </button>
        </div>
      </DialogContent>
    </Dialog>
  );
};
