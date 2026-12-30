// DO の alarm は 1 本しか無い。仕事ごとの次の時刻を持ち、いちばん早い時刻にだけ掛ける。
// 仕事の側が直に setAlarm すると、ほかの仕事の予定が上書きで消える。
import type {
  ProactiveNotificationStorage,
  ProactiveNotificationTransaction,
} from "./proactive-notification-store";

const SLOTS = ["proactive", "daily"] as const;
export type AlarmSlot = (typeof SLOTS)[number];

const slotKey = (slot: AlarmSlot): string => `alarm:${slot}`;

export const readAlarmSlot = async (
  transaction: ProactiveNotificationTransaction,
  slot: AlarmSlot,
): Promise<number | null> => (await transaction.get<number | null>(slotKey(slot))) ?? null;

export const setAlarmSlot = async (
  transaction: ProactiveNotificationTransaction,
  slot: AlarmSlot,
  time: number | null,
): Promise<void> => {
  await transaction.put(slotKey(slot), time);
  const times: number[] = [];
  for (const name of SLOTS) {
    const at = await readAlarmSlot(transaction, name);
    if (at !== null) times.push(at);
  }
  if (times.length) await transaction.setAlarm(Math.min(...times));
  else await transaction.deleteAlarm();
};

// 話しかけの store には、alarm の操作が自分の枠にだけ効く storage を渡す。
export const proactiveSlotStorage = (
  storage: ProactiveNotificationStorage,
): ProactiveNotificationStorage => ({
  transaction: (closure) =>
    storage.transaction((transaction) =>
      closure({
        get: (key) => transaction.get(key),
        put: (key, value) => transaction.put(key, value),
        list: (options) => transaction.list(options),
        setAlarm: (time) => setAlarmSlot(transaction, "proactive", time),
        deleteAlarm: () => setAlarmSlot(transaction, "proactive", null),
      }),
    ),
});
