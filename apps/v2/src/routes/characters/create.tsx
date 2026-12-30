import { useEffect, useState } from "react";

import { createFileRoute, getRouteApi, Link } from "@tanstack/react-router";

import { CreateCharacterEntry } from "../../component/create-character-entry";
import { CreateResultFlow } from "../../component/create-result-flow";
import { ChevronIcon, PencilIcon } from "../../component/make-screen";
import { characterDraftKey, readCharacterDraft } from "../../lib/character-draft";

import type { CharacterDraftInput } from "../../lib/character-draft-request";

// 話しながら決めるの途中。2 つめの質問まで行っていれば 2、答えだけあれば 1。
const readInterviewProgress = (ownerUserId: string): number | null => {
  try {
    const raw = localStorage.getItem(`v2-create-interview:${encodeURIComponent(ownerUserId)}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { firstAnswer?: string; question?: unknown };
    if (parsed.question) return 2;
    return typeof parsed.firstAnswer === "string" && parsed.firstAnswer.trim() !== "" ? 1 : null;
  } catch {
    return null;
  }
};
import { readCharacterEditorIdentity } from "../../server/character-editor-identity";

const routeApi = getRouteApi("/characters/create");

// 板 CreateCharacter。頭に戻ると題、つくりかけがあれば「つづきから」の行を出す。
export const CreateCharacterPage = () => {
  const { ownerUserId } = routeApi.useLoaderData();
  const [hasDraft, setHasDraft] = useState(false);
  const [interviewStep, setInterviewStep] = useState<number | null>(null);
  const [request, setRequest] = useState<CharacterDraftInput | null>(null);
  const [showResult, setShowResult] = useState(false);
  useEffect(() => {
    setHasDraft(readCharacterDraft(characterDraftKey(ownerUserId)) !== null);
    setInterviewStep(readInterviewProgress(ownerUserId));
  }, [ownerUserId, showResult]);
  if (request && showResult) {
    return (
      <CreateResultFlow
        ownerUserId={ownerUserId}
        input={request}
        onBack={() => setShowResult(false)}
        onDiscard={() => {
          setRequest(null);
          setShowResult(false);
        }}
      />
    );
  }
  return (
    <main className="v2-make">
      <div className="v2-make-head">
        <Link to="/create" className="v2-make-icon-button" aria-label="つくるへ戻る">
          <ChevronIcon />
        </Link>
        <span className="v2-make-head-title">キャラをつくる</span>
      </div>
      {hasDraft && (
        <Link
          to="/characters/new"
          aria-label="つくりかけをつづきからつくる"
          className="v2-make-press-row"
        >
          <span className="v2-make-press-row-icon">
            <PencilIcon />
          </span>
          <span className="v2-make-row-text">
            <span className="v2-make-row-name">つくりかけ</span>
            <span className="v2-make-row-note">こだわって・始まり方</span>
          </span>
          <span className="v2-make-press-row-go">つづきから</span>
          <ChevronIcon />
        </Link>
      )}
      {interviewStep !== null && (
        <Link
          to="/characters/interview"
          aria-label="話しながら決めるをつづきからつくる"
          className="v2-make-press-row"
        >
          <span className="v2-make-press-row-icon">
            <PencilIcon />
          </span>
          <span className="v2-make-row-text">
            <span className="v2-make-row-name">つくりかけ</span>
            <span className="v2-make-row-note">話しながら・質問 {interviewStep} つめ</span>
          </span>
          <span className="v2-make-press-row-go">つづきから</span>
          <ChevronIcon />
        </Link>
      )}
      <CreateCharacterEntry
        ownerUserId={ownerUserId}
        initial={request ?? undefined}
        onGenerate={(keywords, template) => {
          setRequest(template ? { keywords, template } : { keywords });
          setShowResult(true);
        }}
      />
    </main>
  );
};

export const Route = createFileRoute("/characters/create")({
  loader: () => readCharacterEditorIdentity(),
  component: CreateCharacterPage,
});
