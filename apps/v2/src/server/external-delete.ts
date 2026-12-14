// 削除 API に共通の外部実体削除。D1 の行を消す前に呼び、失敗した時は
// D1 側の鍵と記憶本文を残して retry できるようにする。
import { deleteMemoryVectors, type MemoryVectorDeleteTarget } from "./memory-reset";

export type ExternalCopyDeletePayload = {
  memories: MemoryVectorDeleteTarget[];
  r2Keys: string[];
};

export class ExternalDeleteError extends Error {
  readonly r2Failures: number;
  readonly vectorDeleteFailed: boolean;

  constructor(r2Failures: number, vectorDeleteFailed: boolean) {
    super(`external copy deletion failed: r2=${r2Failures}, vector=${vectorDeleteFailed}`);
    this.name = "ExternalDeleteError";
    this.r2Failures = r2Failures;
    this.vectorDeleteFailed = vectorDeleteFailed;
  }
}

const deleteR2Keys = async (env: Cloudflare.Env, r2Keys: string[]): Promise<number> => {
  const bucket = env.BUCKET as R2Bucket | undefined;
  if (r2Keys.length === 0) return 0;
  if (!bucket) return r2Keys.length;
  const settled = await Promise.allSettled(r2Keys.map((key) => bucket.delete(key)));
  return settled.filter((item) => item.status === "rejected").length;
};

const deleteVectors = async (
  env: Cloudflare.Env,
  memories: MemoryVectorDeleteTarget[],
  onError?: (error: unknown) => void,
): Promise<boolean> => {
  try {
    await deleteMemoryVectors(env, memories);
    return false;
  } catch (error) {
    onError?.(error);
    return true;
  }
};

// R2 と Vectorize を並行して消す。どちらかが失敗した時は例外へ倒し、
// 呼び出し側が D1 の atomic batch へ進まないようにする。
export const deleteExternalCopies = async (
  env: Cloudflare.Env,
  cascade: ExternalCopyDeletePayload,
  onVectorError?: (error: unknown) => void,
): Promise<void> => {
  const [vectorDeleteFailed, r2Failures] = await Promise.all([
    deleteVectors(env, cascade.memories, onVectorError),
    deleteR2Keys(env, cascade.r2Keys),
  ]);
  if (vectorDeleteFailed || r2Failures > 0) {
    throw new ExternalDeleteError(r2Failures, vectorDeleteFailed);
  }
};
