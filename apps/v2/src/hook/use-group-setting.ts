// グループの設定。画面は先に直し、保存できなければ戻して知らせる。
import { useRef, useState } from "react";

import { saveGroupSetting, type GroupSettingPatch } from "../lib/groups";
import { showToast } from "../lib/toast";

import type { GroupView } from "../server/api-group";

export const useGroupSetting = (groupId: string, group: GroupView["group"]) => {
  const [setting, setSetting] = useState(group);
  const saved = useRef(group);
  const save = async (patch: GroupSettingPatch) => {
    setSetting((current) => ({ ...current, ...patch }));
    try {
      await saveGroupSetting(groupId, patch);
      saved.current = { ...saved.current, ...patch };
    } catch (error) {
      setSetting(saved.current);
      showToast({ text: error instanceof Error ? error.message : "保存できませんでした。" });
    }
  };
  return { setting, edit: setSetting, save };
};
