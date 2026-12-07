import { useId, useRef, useState } from "react";

export const REFERENCE_IMAGE_MAX_BYTES = 4 * 1024 * 1024;
const ACCEPTED_TYPES = ["image/png", "image/jpeg", "image/webp"] as const;

export type ReferenceImageValue = {
  name: string;
  mediaType: (typeof ACCEPTED_TYPES)[number];
  // data: URL の頭を除いた base64。API へそのまま送る。
  data: string;
  previewUrl: string;
};

export type ReadReferenceResult =
  | { ok: true; value: ReferenceImageValue }
  | { ok: false; message: string };

const isAcceptedType = (type: string): type is ReferenceImageValue["mediaType"] =>
  (ACCEPTED_TYPES as readonly string[]).includes(type);

// サーバが 400 で返す前に、選んだ時点で理由を言えるよう同じ条件を先に見る。
export const readReferenceImage = (file: File): Promise<ReadReferenceResult> => {
  if (!isAcceptedType(file.type)) {
    return Promise.resolve({ ok: false, message: "PNG・JPEG・WebP の画像を選んでください。" });
  }
  const mediaType = file.type;
  if (file.size > REFERENCE_IMAGE_MAX_BYTES) {
    return Promise.resolve({ ok: false, message: "画像は4MB以内のものを選んでください。" });
  }
  return new Promise((resolve) => {
    const reader = new FileReader();
    reader.onerror = () => resolve({ ok: false, message: "画像を読み込めませんでした。" });
    reader.onload = () => {
      const url = typeof reader.result === "string" ? reader.result : "";
      const comma = url.indexOf(",");
      if (comma < 0) {
        resolve({ ok: false, message: "画像を読み込めませんでした。" });
        return;
      }
      resolve({
        ok: true,
        value: { name: file.name, mediaType, data: url.slice(comma + 1), previewUrl: url },
      });
    };
    reader.readAsDataURL(file);
  });
};

// 自分で上げた画像を参照にして画像を作る入口。作る操作は既存の「画像をもらう」へ任せ、
// ここは参照画像と依頼文を持つだけにする（失敗しても両方残る）。
export const ReferenceImagePicker = ({
  value,
  instruction,
  disabled,
  onChange,
  onInstruction,
}: {
  value: ReferenceImageValue | null;
  instruction: string;
  disabled: boolean;
  onChange: (next: ReferenceImageValue | null) => void;
  onInstruction: (next: string) => void;
}) => {
  const [message, setMessage] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const fileId = useId();

  const pick = async (file: File | undefined) => {
    if (!file) return;
    const result = await readReferenceImage(file);
    if (!result.ok) {
      setMessage(result.message);
      return;
    }
    setMessage(null);
    onChange(result.value);
  };

  return (
    <div className="v2-reference-image">
      <label htmlFor={fileId}>参照画像から作る</label>
      <input
        id={fileId}
        ref={input}
        type="file"
        accept={ACCEPTED_TYPES.join(",")}
        disabled={disabled}
        onChange={(event) => {
          void pick(event.target.files?.[0]);
          // 同じファイルを選び直しても change が出るよう、選択を空へ戻す。
          event.target.value = "";
        }}
      />
      {message && <p role="alert">{message}</p>}
      {value && (
        <>
          <img src={value.previewUrl} alt={`参照画像: ${value.name}`} />
          <input
            value={instruction}
            onChange={(event) => onInstruction(event.target.value)}
            placeholder="例: 夕方の窓辺で"
            aria-label="参照画像への依頼"
            maxLength={500}
          />
          <p>この画像をもとに、「画像をもらう」で作ります。</p>
          <button type="button" disabled={disabled} onClick={() => onChange(null)}>
            参照画像を外す
          </button>
        </>
      )}
    </div>
  );
};
