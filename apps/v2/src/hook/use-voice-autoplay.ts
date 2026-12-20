// 会話画面が読む「声を自動で再生」（RIT-211 FR-9）。読めない時は切として扱う（鳴らない方へ倒す）。
// 自動再生はこの画面で送った発言への返事だけなので、送るたびに読む。設定の画面で変えた値も次の送信から効く。
import { useCallback, useRef } from "react";
import { z } from "zod";

const settingsSchema = z.object({ voiceAutoplay: z.boolean() });

const readVoiceAutoplay = async (): Promise<boolean> => {
  try {
    const res = await fetch("/api/settings");
    if (!res.ok) return false;
    const body = settingsSchema.safeParse(await res.json());
    return body.success && body.data.voiceAutoplay;
  } catch {
    return false;
  }
};

export const useVoiceAutoplay = () => {
  const on = useRef(false);
  // 続けて送った時、遅れて返った古い読みで上書きしない。
  const reads = useRef(0);
  const refresh = useCallback(() => {
    reads.current += 1;
    const read = reads.current;
    // 読み終える前に塊が出たら、前の値でなく切として扱う（鳴らない方へ倒す）。
    on.current = false;
    void readVoiceAutoplay().then((value) => {
      if (read === reads.current) on.current = value;
    });
  }, []);
  return { on, refresh };
};
