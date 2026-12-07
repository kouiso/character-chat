import { z } from "zod";

// 参照画像の上限。上流の img2img へ base64 でそのまま渡すので、Worker のメモリと
// リクエスト本文の大きさを抑えるために復号後 4MB までにする。
export const REFERENCE_IMAGE_MAX_BYTES = 4 * 1024 * 1024;

export const REFERENCE_IMAGE_MEDIA_TYPES = ["image/png", "image/jpeg", "image/webp"] as const;
export type ReferenceImageMediaType = (typeof REFERENCE_IMAGE_MEDIA_TYPES)[number];

// base64 は 3 バイトが 4 文字になる。復号後の上限から本文の上限文字数を決める。
const MAX_BASE64_LENGTH = Math.ceil(REFERENCE_IMAGE_MAX_BYTES / 3) * 4;

export const ReferenceImageSchema = z.object({
  mediaType: z.enum(REFERENCE_IMAGE_MEDIA_TYPES),
  data: z
    .string()
    .min(1)
    .max(MAX_BASE64_LENGTH)
    .regex(/^[A-Za-z0-9+/]+={0,2}$/),
});
export type ReferenceImage = z.infer<typeof ReferenceImageSchema>;

// 申告された種類と中身の先頭バイトを突き合わせる。拡張子や MIME を偽った
// ファイルを上流へ送らず、手前で 400 にできるようにする。
const startsWith = (bytes: Uint8Array, signature: number[], offset = 0): boolean =>
  signature.every((value, index) => bytes[offset + index] === value);

const matchesMediaType = (bytes: Uint8Array, mediaType: ReferenceImageMediaType): boolean => {
  if (mediaType === "image/png") return startsWith(bytes, [0x89, 0x50, 0x4e, 0x47]);
  if (mediaType === "image/jpeg") return startsWith(bytes, [0xff, 0xd8, 0xff]);
  // WebP は "RIFF" + 4 バイトの大きさ + "WEBP"。
  return (
    startsWith(bytes, [0x52, 0x49, 0x46, 0x46]) && startsWith(bytes, [0x57, 0x45, 0x42, 0x50], 8)
  );
};

// 検査を通った参照画像の base64 を返す。通らなければ null。
export const verifyReferenceImage = (image: ReferenceImage): string | null => {
  let binary: string;
  try {
    binary = atob(image.data);
  } catch {
    return null;
  }
  if (binary.length === 0 || binary.length > REFERENCE_IMAGE_MAX_BYTES) return null;
  const head = new Uint8Array(12);
  for (let index = 0; index < head.length && index < binary.length; index += 1) {
    head[index] = binary.charCodeAt(index);
  }
  return matchesMediaType(head, image.mediaType) ? image.data : null;
};
