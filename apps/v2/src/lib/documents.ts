// 資料 API の出入り口（板 Documents）。画面はここだけを叩き、
// 失敗は status とサーバの文を持つ DocumentRequestError で受ける。
import { z } from "zod";

export const characterDocumentSchema = z.object({
  id: z.string(),
  title: z.string(),
  mime: z.string(),
  byteSize: z.number(),
  status: z.enum(["active", "disabled"]),
  createdAt: z.number(),
});
export type CharacterDocument = z.infer<typeof characterDocumentSchema>;

const listSchema = z.object({ documents: z.array(characterDocumentSchema) });
const uploadedSchema = z.object({
  id: z.string(),
  title: z.string(),
  mime: z.string(),
  byteSize: z.number(),
  chunkCount: z.number(),
});
const patchSchema = z.object({ id: z.string(), status: z.enum(["active", "disabled"]) });
const deleteSchema = z.object({ deleted: z.literal(true) });

export class DocumentRequestError extends Error {
  readonly status: number;
  readonly serverMessage: string | null;
  readonly offline: boolean;

  constructor(status: number, serverMessage: string | null, offline = false) {
    super(serverMessage ?? `資料の操作に失敗しました（${status}）`);
    this.name = "DocumentRequestError";
    this.status = status;
    this.serverMessage = serverMessage;
    this.offline = offline;
  }
}

const endpoint = (characterId: string, suffix = "") =>
  `/api/characters/${encodeURIComponent(characterId)}/documents${suffix}`;

const readErrorMessage = async (response: Response): Promise<string | null> => {
  try {
    const body: unknown = await response.json();
    if (typeof body === "object" && body !== null) {
      const message = (body as { message?: unknown }).message;
      if (typeof message === "string") return message;
    }
  } catch {
    // 失敗の本文が読めなくても、status だけは画面へ返す。
  }
  return null;
};

const isAbort = (error: unknown): boolean =>
  typeof error === "object" &&
  error !== null &&
  (error as { name?: unknown }).name === "AbortError";

export const asAbortError = (error: unknown): boolean => isAbort(error);

const requestDocument = async <T>(
  input: RequestInfo | URL,
  schema: z.ZodType<T>,
  init?: RequestInit,
): Promise<T> => {
  let response: Response;
  try {
    response = await fetch(input, { ...init, cache: "no-store" });
  } catch (error) {
    if (isAbort(error)) throw error;
    throw new DocumentRequestError(0, null, typeof navigator !== "undefined" && !navigator.onLine);
  }
  if (!response.ok) {
    throw new DocumentRequestError(response.status, await readErrorMessage(response));
  }
  return schema.parse(await response.json());
};

export const listDocuments = (
  characterId: string,
  signal?: AbortSignal,
): Promise<CharacterDocument[]> =>
  requestDocument(endpoint(characterId), listSchema, { signal }).then((body) => body.documents);

export const uploadDocument = (
  characterId: string,
  input: { file: File; title: string; signal?: AbortSignal },
): Promise<z.infer<typeof uploadedSchema>> => {
  const form = new FormData();
  form.set("file", input.file);
  form.set("title", input.title);
  return requestDocument(endpoint(characterId), uploadedSchema, {
    method: "POST",
    body: form,
    signal: input.signal,
  });
};

export const setDocumentStatus = (
  characterId: string,
  documentId: string,
  status: "active" | "disabled",
): Promise<z.infer<typeof patchSchema>> =>
  requestDocument(endpoint(characterId, `/${encodeURIComponent(documentId)}`), patchSchema, {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ status }),
  });

export const deleteDocument = async (characterId: string, documentId: string): Promise<void> => {
  await requestDocument(endpoint(characterId, `/${encodeURIComponent(documentId)}`), deleteSchema, {
    method: "DELETE",
  });
};
