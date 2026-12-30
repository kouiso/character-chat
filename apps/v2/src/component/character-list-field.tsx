// 板 CharacterEdit のタグの札と、始まり方の並び。
import { useState } from "react";

import { CHARACTER_LIMIT } from "../lib/character-limit";

import { CharCount } from "./char-count";

const CrossIcon = () => (
  <svg
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    aria-hidden="true"
  >
    <path d="M6 6l12 12" />
    <path d="M18 6L6 18" />
  </svg>
);

// 取り込んだ子が持ちうる、そのままでは保存できんタグ。黙って失敗させず文で出す。
export const tagProblem = (tags: string[]): string | null => {
  if (tags.length > CHARACTER_LIMIT.tagCount) {
    return `タグは ${CHARACTER_LIMIT.tagCount} 個までです。札を押して外してください。`;
  }
  if (tags.some((tag) => !tag.trim())) return "空のタグがあります。札を押して外してください。";
  if (tags.some((tag) => tag.trim().length > CHARACTER_LIMIT.tag)) {
    return `${CHARACTER_LIMIT.tag} 文字を超えるタグがあります。札を押して外してください。`;
  }
  return null;
};

export const TagField = ({
  problem,
  tags,
  pending,
  onPendingChange,
  onChange,
}: {
  problem: string | null;
  tags: string[];
  // 打ちかけの 1 つ。長すぎる間は保存も止めるので、値は呼ぶ側で持つ。
  pending: string;
  onPendingChange: (value: string) => void;
  onChange: (tags: string[]) => void;
}) => {
  const full = tags.length >= CHARACTER_LIMIT.tagCount;
  const value = pending.trim();
  const add = () => {
    if (!value || full || value.length > CHARACTER_LIMIT.tag) return;
    if (!tags.includes(value)) onChange([...tags, value]);
    onPendingChange("");
  };
  return (
    <div className="v2-edit-field" role="group" aria-label="タグ">
      <div className="v2-edit-label">タグ</div>
      <div className="v2-edit-chips">
        {tags.map((tag) => (
          <button
            key={tag}
            type="button"
            className="v2-edit-chip"
            aria-label={`タグ「${tag}」を外す`}
            onClick={() => onChange(tags.filter((item) => item !== tag))}
          >
            <span>{tag}</span>
            <CrossIcon />
          </button>
        ))}
      </div>
      {problem && (
        <p className="v2-edit-note" role="alert">
          {problem}
        </p>
      )}
      <div className="v2-edit-add">
        <input
          type="text"
          aria-label="足すタグ"
          aria-invalid={value.length > CHARACTER_LIMIT.tag}
          placeholder="例: 年上"
          value={pending}
          disabled={full}
          onChange={(event) => onPendingChange(event.target.value)}
          onKeyDown={(event) => {
            // 変換の確定の Enter では足さない。フォームの保存にもさせない。
            if (event.key !== "Enter") return;
            event.preventDefault();
            if (!event.nativeEvent.isComposing) add();
          }}
        />
        <button type="button" aria-label="タグを足す" disabled={full} onClick={add}>
          足す
        </button>
      </div>
      <CharCount label="タグ" count={value.length} max={CHARACTER_LIMIT.tag} />
      <div className="v2-edit-note">
        {full
          ? `タグは ${CHARACTER_LIMIT.tagCount} 個までです。札を押して外すと、足せます。`
          : "1 つずつ足します。札を押すと外れます。"}
      </div>
    </div>
  );
};

export const OpeningField = ({
  scenes,
  onChange,
}: {
  scenes: string[];
  onChange: (scenes: string[]) => void;
}) => {
  // 途中の行を外しても打っている欄が入れ替わらないよう、行ごとの鍵を持つ
  const [keys, setKeys] = useState<string[]>(() => scenes.map(() => crypto.randomUUID()));
  return (
    <div className="v2-edit-field" role="group" aria-label="始まり方">
      <div className="v2-edit-label">始まり方</div>
      {scenes.map((scene, index) => (
        <div key={keys[index] ?? index}>
          <div className="v2-edit-add">
            <input
              type="text"
              aria-label={`始まり方 ${index + 1}`}
              aria-invalid={scene.length > CHARACTER_LIMIT.openingScene}
              value={scene}
              onChange={(event) =>
                onChange(scenes.map((item, at) => (at === index ? event.target.value : item)))
              }
            />
            <button
              type="button"
              className="v2-edit-remove"
              aria-label={`始まり方 ${index + 1} を外す`}
              onClick={() => {
                setKeys(keys.filter((_, at) => at !== index));
                onChange(scenes.filter((_, at) => at !== index));
              }}
            >
              <CrossIcon />
            </button>
          </div>
          <CharCount label="始まり方" count={scene.length} max={CHARACTER_LIMIT.openingScene} />
        </div>
      ))}
      <button
        type="button"
        className="v2-edit-surface"
        disabled={scenes.length >= CHARACTER_LIMIT.openingCount}
        onClick={() => {
          setKeys([...keys, crypto.randomUUID()]);
          onChange([...scenes, ""]);
        }}
      >
        始まり方を足す
      </button>
      <div className="v2-edit-note">話し始める時に、この中から選べます。</div>
    </div>
  );
};
