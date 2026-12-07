// ロアブック API の出入り口（#381）。画面はここだけを叩き、
// 失敗は status とサーバの code を持つ LoreRequestError で受ける。
import { z } from "zod";

export const loreEntrySchema = z.object({
  id: z.string(),
  keyword: z.string(),
  content: z.string(),
  createdAt: z.number(),
  updatedAt: z.number(),
});
export type LoreEntry = z.infer<typeof loreEntrySchema>;

const listSchema = z.object({ entries: z.array(loreEntrySchema) });
const entrySchema = z.object({ entry: loreEntrySchema });
const deleteSchema = z.object({ deleted: z.literal(true) });
const errorSchema = z.object({ code: z.string() });

export type LoreErrorCode =
  | "invalid"
  | "duplicate_keyword"
  | "limit_reached"
  | "not_found"
  | "conflict"
  | null;

export class LoreRequestError extends Error {
  readonly status: number;
  readonly code: LoreErrorCode;
  readonly offline: boolean;

  constructor(status: number, code: LoreErrorCode, offline = false) {
    super(code ?? `資料の操作に失敗しました（${status}）`);
    this.name = "LoreRequestError";
    this.status = status;
    this.code = code;
    this.offline = offline;
  }
}

const endpoint = (characterId: string, suffix = "") =>
  `/api/characters/${encodeURIComponent(characterId)}/lore${suffix}`;

const readErrorCode = async (response: Response): Promise<LoreErrorCode> => {
  try {
    const parsed = errorSchema.safeParse(await response.json());
    if (!parsed.success) return null;
    const code = parsed.data.code;
    if (
      code === "invalid" ||
      code === "duplicate_keyword" ||
      code === "limit_reached" ||
      code === "not_found" ||
      code === "conflict"
    ) {
      return code;
    }
  } catch {
    // 失敗の本文が読めなくても、status だけは画面へ返す。
  }
  return null;
};

const isAbort = (error: unknown): boolean =>
  error instanceof DOMException && error.name === "AbortError";

const requestLore = async <T>(
  input: RequestInfo | URL,
  schema: z.ZodType<T>,
  init?: RequestInit,
): Promise<T> => {
  let response: Response;
  try {
    response = await fetch(input, { ...init, cache: "no-store" });
  } catch (error) {
    if (isAbort(error)) throw error;
    throw new LoreRequestError(0, null, typeof navigator !== "undefined" && !navigator.onLine);
  }
  if (!response.ok) {
    throw new LoreRequestError(response.status, await readErrorCode(response));
  }
  return schema.parse(await response.json());
};

const jsonInit = (method: string, body: unknown): RequestInit => ({
  method,
  headers: { "content-type": "application/json" },
  body: JSON.stringify(body),
});

export const listLoreEntries = (characterId: string, signal?: AbortSignal): Promise<LoreEntry[]> =>
  requestLore(endpoint(characterId), listSchema, { signal }).then((body) => body.entries);

export const createLoreEntry = (
  characterId: string,
  input: { keyword: string; content: string },
): Promise<LoreEntry> =>
  requestLore(endpoint(characterId), entrySchema, jsonInit("POST", input)).then(
    (body) => body.entry,
  );

export const updateLoreEntry = (
  characterId: string,
  loreId: string,
  input: { keyword: string; content: string; expectedUpdatedAt?: number },
): Promise<LoreEntry> =>
  requestLore(
    endpoint(characterId, `/${encodeURIComponent(loreId)}`),
    entrySchema,
    jsonInit("PUT", input),
  ).then((body) => body.entry);

export const deleteLoreEntry = async (
  characterId: string,
  loreId: string,
  expectedUpdatedAt: number,
): Promise<void> => {
  await requestLore(
    endpoint(characterId, `/${encodeURIComponent(loreId)}`),
    deleteSchema,
    jsonInit("DELETE", { expectedUpdatedAt }),
  );
};
