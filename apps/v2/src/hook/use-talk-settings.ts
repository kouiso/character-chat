// この子との設定の読み書き（#319）。押した瞬間に画面を変え、保存に失敗したら保存済みの値へ戻す。
import { useCallback, useEffect, useRef, useState } from "react";

import { subscribeToPush } from "../lib/push";
import {
  getHideText,
  getPreference,
  getProactive,
  putPreference,
  putProactive,
  type ImagePreference,
  type ProactiveSettings,
  type SaveResult,
} from "../lib/talk-settings";
import { getVoice, VOICE_TYPE_LABELS } from "../lib/voice";
import { DEFAULT_PROACTIVE_SETTINGS } from "../server/proactive-notification-policy";

export type Section = "proactive" | "image";
export type SaveFailure = { offline: boolean; retry: () => void };
export type StepperSheet = "count" | "idle";
export type Permission = "default" | "granted" | "denied" | "unsupported";

const detectPermission = (): Permission =>
  typeof navigator.serviceWorker === "object" &&
  typeof globalThis.PushManager === "function" &&
  typeof Notification !== "undefined"
    ? Notification.permission
    : "unsupported";

type Data = {
  settings: ProactiveSettings | null;
  nextAt: number | null;
  preference: ImagePreference;
};

export const useTalkSettings = (characterId: string) => {
  const [data, setData] = useState<Data | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [loadKey, setLoadKey] = useState(0);
  const [voiceLabel, setVoiceLabel] = useState<string | null>(null);
  const [hideText, setHideText] = useState(true);
  // 失敗は欄ごとに持つ。片方の知らせが、もう片方の失敗で消えないようにする。
  const [failures, setFailures] = useState<Partial<Record<Section, SaveFailure>>>({});
  const [sheet, setSheet] = useState<StepperSheet | null>(null);
  // 通知の許可はブラウザだけが知る。サーバの描画と合わせるため、載ってから確かめる。
  const [permission, setPermission] = useState<Permission | null>(null);
  const [pushFailed, setPushFailed] = useState(false);
  const [asking, setAsking] = useState(false);
  // 保存済みの値（失敗した時の戻し先）と、項目ごとの保存の順番。
  const confirmed = useRef<Data | null>(null);
  const chains = useRef<Record<Section, Promise<void>>>({
    proactive: Promise.resolve(),
    image: Promise.resolve(),
  });
  const latest = useRef<Record<Section, number>>({ proactive: 0, image: 0 });
  // 保存が返る前に話しかけを切った人には、通知の許可を聞かない。
  const wantsProactive = useRef(false);

  const subscribe = useCallback(async () => {
    const result = await subscribeToPush().catch(() => "failed" as const);
    setPermission(detectPermission());
    setPushFailed(result === "failed" || result === "unavailable");
  }, []);

  useEffect(() => {
    let alive = true;
    Promise.all([getProactive(characterId), getPreference(characterId)]).then(
      ([proactive, preference]) => {
        if (!alive) return;
        const next = { settings: proactive.settings, nextAt: proactive.nextAt ?? null, preference };
        confirmed.current = next;
        setData(next);
        const current = detectPermission();
        setPermission(current);
        // 許可済みでも届けられるとは限らないので、購読を確かめ直す。
        if (current === "granted" && proactive.settings?.enabled) void subscribe();
      },
      () => {
        if (alive) setLoadFailed(true);
      },
    );
    // 声と通知の文の設定は飾り。読めなくても画面は出す。
    getVoice(characterId).then(
      (voice) => {
        if (alive) setVoiceLabel(VOICE_TYPE_LABELS[voice.voiceType]);
      },
      () => {},
    );
    void getHideText().then((value) => {
      if (alive) setHideText(value);
    });
    return () => {
      alive = false;
    };
  }, [characterId, loadKey, subscribe]);

  const save = <Value>(
    section: Section,
    value: Value,
    apply: (base: Data, next: Value) => Data,
    write: (next: Value) => Promise<SaveResult>,
    after?: (isLatest: () => boolean) => Promise<void>,
  ) => {
    const seq = ++latest.current[section];
    const isLatest = () => latest.current[section] === seq;
    setFailures((current) => ({ ...current, [section]: undefined }));
    setData((current) => current && apply(current, value));
    chains.current[section] = chains.current[section].then(async () => {
      const result = await write(value);
      if (result === "saved") {
        if (confirmed.current) confirmed.current = apply(confirmed.current, value);
        await after?.(isLatest);
        return;
      }
      // 後の保存が控えている時は、その結果に任せる。
      if (!isLatest()) return;
      const saved = confirmed.current;
      if (saved) {
        setData((current) =>
          current && section === "image"
            ? { ...current, preference: saved.preference }
            : current && { ...current, settings: saved.settings, nextAt: saved.nextAt },
        );
      }
      // 後ろの知らせが見えるようにシートを閉じる。開き直すのは本人に任せる。
      if (section === "proactive") setSheet(null);
      setFailures((current) => ({
        ...current,
        [section]: {
          offline: result === "offline",
          retry: () => save(section, value, apply, write, after),
        },
      }));
    });
  };

  // 次の予定は保存のたびに仕組みの側で決め直されるので、読み直す。
  const refreshNextAt = async (isLatest: () => boolean) => {
    const proactive = await getProactive(characterId).catch(() => null);
    if (!proactive || !isLatest()) return;
    const nextAt = proactive.nextAt ?? null;
    if (confirmed.current) confirmed.current = { ...confirmed.current, nextAt };
    setData((current) => current && { ...current, nextAt });
  };

  // 通知の許可は、話しかけを入れた事が保存できてから聞く。
  const writeProactive = async (next: ProactiveSettings) => {
    const wasEnabled = confirmed.current?.settings?.enabled === true;
    const result = await putProactive(characterId, next);
    if (result === "saved" && !wasEnabled && next.enabled && wantsProactive.current) {
      // 保存を待つ間に許可の状態が変わり得るので、ここで確かめ直す。
      const current = detectPermission();
      if (current === "default") setAsking(true);
      else if (current === "granted") void subscribe();
    }
    return result;
  };

  const saveSettings = (patch: Partial<ProactiveSettings>) => {
    const settings = {
      ...(data?.settings ?? { ...DEFAULT_PROACTIVE_SETTINGS, enabled: false }),
      ...patch,
    };
    wantsProactive.current = settings.enabled;
    save(
      "proactive",
      settings,
      (base, next) => ({ ...base, settings: next }),
      writeProactive,
      refreshNextAt,
    );
  };

  const savePreference = (patch: Partial<ImagePreference>) => {
    if (!data) return;
    save(
      "image",
      { ...data.preference, ...patch },
      (base, next) => ({ ...base, preference: next }),
      (next) => putPreference(characterId, next),
    );
  };

  return {
    data,
    loadFailed,
    reload: () => {
      setLoadFailed(false);
      setLoadKey((key) => key + 1);
    },
    voiceLabel,
    hideText,
    failures,
    sheet,
    openSheet: setSheet,
    closeSheet: () => setSheet(null),
    permission,
    pushFailed,
    asking,
    closeAsk: () => setAsking(false),
    allow: () => {
      setAsking(false);
      void subscribe();
    },
    retryPermission: () => void subscribe(),
    saveSettings,
    savePreference,
  };
};

export type TalkSettingsEditor = ReturnType<typeof useTalkSettings>;
