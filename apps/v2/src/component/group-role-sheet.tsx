// 板 Groups「「自分で決める」を押した時」。グループの会話（板 GroupTalk）の「あなたの立場」も同じ形。
import { useEffect, useRef, useState } from "react";

import { GROUP_ROLE_MAX, type GroupLead } from "../lib/groups";

import { CharCount } from "./char-count";
import { CheckIcon, Sheet } from "./make-screen";
import { handleSheetKeyDown } from "./option-sheet";

import "./group-screen.css";

const PRESETS = ["王様", "社長", "先輩", "ご主人さま"];

// 保存してある自作の立場を、下書きの初めの値にするための判定
export const initialRoleFreeText = (userRole: string) =>
  PRESETS.includes(userRole) ? "" : userRole;

export const GROUP_LEAD_LABELS: Record<GroupLead, string> = {
  auto: "おまかせ",
  user: "あなたが主導",
  member: "みんなが主導",
};
const LEAD_ORDER = ["auto", "user", "member"] as const;

export const GroupRoleSheet = ({
  userRole,
  freeText,
  lead,
  onUserRole,
  onFreeText,
  onLead,
  onClose,
}: {
  userRole: string;
  freeText: string;
  lead: GroupLead;
  onUserRole: (value: string) => void;
  onFreeText: (value: string) => void;
  onLead: (value: GroupLead) => void;
  onClose: () => void;
}) => {
  const [free, setFree] = useState(() => userRole !== "" && !PRESETS.includes(userRole));
  const dialogRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const restore = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const selected = dialogRef.current?.querySelector<HTMLElement>(
      '[role="radio"][aria-checked="true"]',
    );
    (selected ?? dialogRef.current)?.focus();
    return () => restore?.focus();
  }, []);
  const choices = [
    { label: "おまかせ", checked: !free && userRole === "", value: "", free: false },
    ...PRESETS.map((preset) => ({
      label: preset,
      checked: !free && userRole === preset,
      value: preset,
      free: false,
    })),
    // 定型を選ぶと userRole が上書きされるので、書いた文は別に持った下書きから戻す
    { label: "自由に書く", checked: free, value: freeText, free: true },
  ];
  return (
    <Sheet
      title="自分で決める"
      closeLabel="自分で決めるを閉じる"
      onClose={onClose}
      dialogRef={dialogRef}
      onKeyDown={(event) => {
        // 変換中の Escape と Tab は IME の操作なので、シートを動かさない
        if (!event.nativeEvent.isComposing) {
          handleSheetKeyDown(event, dialogRef.current, onClose);
        }
      }}
    >
      <div className="v2-group-sheet">
        <div className="v2-group-sheet-label">あなたの立場</div>
        <div role="radiogroup" aria-label="あなたの立場" className="v2-group-chips">
          {choices.map((choice) => (
            <button
              key={choice.label}
              type="button"
              role="radio"
              aria-checked={choice.checked}
              className="v2-group-chip"
              onClick={() => {
                setFree(choice.free);
                onUserRole(choice.value);
              }}
            >
              {choice.checked && <CheckIcon />}
              <span>{choice.label}</span>
            </button>
          ))}
        </div>
        {free && (
          <>
            <input
              aria-label="自由に書く立場"
              className="v2-make-input"
              value={userRole}
              onChange={(event) => {
                onFreeText(event.target.value);
                onUserRole(event.target.value);
              }}
              onKeyDown={(event) => {
                // 親フォームの送信を止める。変換の確定は IME に任せる
                if (event.key === "Enter" && !event.nativeEvent.isComposing) {
                  event.preventDefault();
                }
              }}
            />
            <CharCount label="あなたの立場" count={userRole.length} max={GROUP_ROLE_MAX} />
          </>
        )}
        <div className="v2-group-sheet-label">この場の主導</div>
        <div role="group" aria-label="この場の主導" className="v2-group-segment">
          {LEAD_ORDER.map((value) => (
            <button
              key={value}
              type="button"
              aria-pressed={lead === value}
              onClick={() => onLead(value)}
            >
              {GROUP_LEAD_LABELS[value]}
            </button>
          ))}
        </div>
        <p className="v2-clip-hint">次の返事から、みんながあなたに向いて話します。</p>
      </div>
    </Sheet>
  );
};
