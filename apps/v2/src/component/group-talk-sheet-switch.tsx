// 開いているシートを出し分ける。
import { useState } from "react";

import { useNavigate } from "@tanstack/react-router";

import { GroupDeleteSheet } from "./group-delete-sheet";
import { GroupRoleSheet, initialRoleFreeText } from "./group-role-sheet";
import {
  GroupCountSheet,
  GroupMenuSheet,
  GroupMoodSheet,
  GroupOwnActionSheet,
  GroupReplyActionSheet,
  GroupSceneSheet,
} from "./group-talk-sheet";
import { messageLayers } from "../lib/message-layers";

import type { GroupMood } from "../lib/groups";
import type { TalkMessage } from "../hook/use-group-talk";
import type { useGroupSetting } from "../hook/use-group-setting";
import type { GroupView } from "../server/api-group";

export type SheetName =
  | "menu"
  | "delete"
  | "count"
  | "scene"
  | "mood"
  | "role"
  | "own"
  | "reply"
  | null;

type SheetProps = {
  groupId: string;
  view: GroupView;
  setSheet: (sheet: SheetName) => void;
  settings: ReturnType<typeof useGroupSetting>;
  mood: GroupMood;
  onMood: (value: GroupMood) => void;
  target: TalkMessage | null;
  onRewrite: (message: TalkMessage) => void;
  freeRole: string;
  onFreeRole: (value: string) => void;
};

const DeleteSheet = ({ groupId, view, setSheet }: SheetProps) => {
  const navigate = useNavigate();
  return (
    <GroupDeleteSheet
      groupId={groupId}
      title={view.group.title}
      onDone={() => void navigate({ to: "/groups" })}
      onClose={() => setSheet(null)}
    />
  );
};

// 立場と返事の数は、開いている間は画面だけ直し、閉じる時に 1 回保存する
const CountSheet = ({ settings: { setting, edit, save }, setSheet }: SheetProps) => (
  <GroupCountSheet
    count={setting.replyCount}
    onCount={(replyCount) => edit((current) => ({ ...current, replyCount }))}
    onClose={() => {
      setSheet(null);
      void save({ replyCount: setting.replyCount });
    }}
  />
);

const RoleSheet = ({
  settings: { setting, edit, save },
  setSheet,
  freeRole,
  onFreeRole,
}: SheetProps) => (
  <GroupRoleSheet
    userRole={setting.userRole}
    freeText={freeRole}
    onFreeText={onFreeRole}
    lead={setting.lead}
    onUserRole={(userRole) => edit((current) => ({ ...current, userRole }))}
    onLead={(lead) => edit((current) => ({ ...current, lead }))}
    onClose={() => {
      setSheet(null);
      void save({ userRole: setting.userRole.trim(), lead: setting.lead });
    }}
  />
);

// 画面に出していない心の声は、コピーにも入れない
const copyText = (content: string, showInner: boolean) =>
  messageLayers(content, false)
    .filter((layer) => showInner || layer.kind !== "inner")
    .map((layer) => layer.text.trim())
    .join("\n");

const SHEETS: Record<Exclude<SheetName, null>, (props: SheetProps) => React.ReactNode> = {
  menu: ({ view, setSheet }) => (
    <GroupMenuSheet
      title={view.group.title}
      names={view.members.map((m) => m.name)}
      onDelete={() => setSheet("delete")}
      onClose={() => setSheet(null)}
    />
  ),
  delete: (props) => <DeleteSheet {...props} />,
  count: (props) => <CountSheet {...props} />,
  role: (props) => <RoleSheet {...props} />,
  scene: ({ settings, setSheet }) => (
    <GroupSceneSheet scene={settings.setting.scene} onClose={() => setSheet(null)} />
  ),
  mood: ({ mood, onMood, setSheet }) => (
    <GroupMoodSheet
      mood={mood}
      onPick={(value) => {
        onMood(value);
        setSheet(null);
      }}
      onClose={() => setSheet(null)}
    />
  ),
  own: ({ target, onRewrite, setSheet }) =>
    target && (
      <GroupOwnActionSheet
        onRewrite={() => {
          onRewrite(target);
          setSheet(null);
        }}
        onClose={() => setSheet(null)}
      />
    ),
  reply: ({ target, settings, setSheet }) =>
    target && (
      <GroupReplyActionSheet
        onCopy={() => {
          void navigator.clipboard.writeText(copyText(target.content, settings.setting.showInner));
          setSheet(null);
        }}
        onClose={() => setSheet(null)}
      />
    ),
};

export const GroupSheets = ({
  sheet,
  ...props
}: Omit<SheetProps, "freeRole" | "onFreeRole"> & { sheet: SheetName }) => {
  // シートは閉じると作り直されるので、自由に書いた立場の下書きはここで持つ
  const [freeRole, setFreeRole] = useState(() => initialRoleFreeText(props.view.group.userRole));
  return sheet && SHEETS[sheet]({ ...props, freeRole, onFreeRole: setFreeRole });
};
