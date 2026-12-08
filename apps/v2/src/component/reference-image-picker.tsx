import { useId, useRef, useState } from "react";

export const REFERENCE_IMAGE_MAX_BYTES = 4 * 1024 * 1024;
const ACCEPTED_TYPES = ["image/png", "image/jpeg", "image/webp"] as const;

export type ReferenceImageValue = {
  name: string;
  mediaType: (typeof ACCEPTED_TYPES)[number];
  data: string;
  previewUrl: string;
};

export type ReadReferenceResult =
  | { ok: true; value: ReferenceImageValue }
  | { ok: false; message: string };

const isAcceptedType = (type: string): type is ReferenceImageValue["mediaType"] =>
  (ACCEPTED_TYPES as readonly string[]).includes(type);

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
  const latestPick = useRef(0);

  const pick = async (file: File | undefined) => {
    if (!file) return;
    latestPick.current += 1;
    const mine = latestPick.current;
    const result = await readReferenceImage(file);
    if (mine !== latestPick.current) return;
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
            disabled={disabled}
          />
          <p>この画像をもとに、「画像をもらう」で作ります。</p>
          <button
            type="button"
            disabled={disabled}
            onClick={() => {
              latestPick.current += 1;
              onChange(null);
            }}
          >
            参照画像を外す
          </button>
        </>
      )}
    </div>
  );
};
