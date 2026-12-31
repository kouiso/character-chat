// OpenRouter の価格表（USD/token）。取れん時は空（見込みは「不明」で進める）。
import type { PriceTable } from "./memory-bench/harness";

const DEFAULT_BASE_URL = "https://openrouter.ai/api/v1";

type ModelList = {
  data?: { id?: string; pricing?: { prompt?: string; completion?: string } }[];
};

const toPriceTable = (list: ModelList): PriceTable => {
  const table: PriceTable = {};
  for (const entry of list.data ?? []) {
    if (!entry.id) continue;
    table[entry.id] = {
      inputUsd: Number(entry.pricing?.prompt ?? 0),
      outputUsd: Number(entry.pricing?.completion ?? 0),
    };
  }
  return table;
};

export const fetchOpenRouterPrices = async (
  env: Record<string, string | undefined>,
  fetchImpl: typeof fetch = fetch,
): Promise<PriceTable> => {
  try {
    // モデル呼び出しと同じ指定を読む。指定がある時に本物へ鍵を送らんため。
    const base = env.V2_OPENROUTER_BASE_URL || DEFAULT_BASE_URL;
    const response = await fetchImpl(`${base}/models`, {
      headers: { Authorization: `Bearer ${env.OPENROUTER_API_KEY ?? ""}` },
    });
    if (!response.ok) return {};
    return toPriceTable((await response.json()) as ModelList);
  } catch {
    return {};
  }
};
