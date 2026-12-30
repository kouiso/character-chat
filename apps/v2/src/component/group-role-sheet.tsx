// 板 Groups「「自分で決める」を押した時」。グループの会話（板 GroupTalk）の「あなたの立場」も同じ形。
import { useState } from "react";

import { GROUP_ROLE_MAX, type GroupLead } from "../lib/groups";

import { CharCount } from "./char-count";
import { CheckIcon, Sheet } from "./make-screen";

import "./group-screen.css";

const PRESETS = ["王様", "社長", "先輩", "ご主人さま"];

export const GROUP_LEAD_LABELS: Record<GroupLead, string> = {
  auto: "おまかせ",
  user: "あなたが主導",
  member: "みんなが主導",
};
const LEAD_ORDER = ["auto", "user", "member"] as const;

export const GroupRoleSheet = ({
  userRole,
  lead,
  onUserRole,
  onLead,
  onClose,
}: {
  userRole: string;
  lead: GroupLead;
  onUserRole: (value: string) => void;
  onLead: (value: GroupLead) => void;
  onClose: () => void;
}) => {
  const [free, setFree] = useState(() => userRole !== "" && !PRESETS.includes(userRole));
  const choices = [
    { label: "おまかせ", checked: !free && userRole === "", value: "", free: false },
    ...PRESETS.map((preset) => ({
      label: preset,
      checked: !free && userRole === preset,
      value: preset,
      free: false,
    })),
    // 選び直しで書いた文を失わないよう、書いた文がある時はそのまま残す
    {
      label: "自由に書く",
      checked: free,
      value: PRESETS.includes(userRole) ? "" : userRole,
      free: true,
    },
  ];
  return (
    <Sheet title="自分で決める" closeLabel="自分で決めるを閉じる" onClose={onClose}>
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
              onChange={(event) => onUserRole(event.target.value)}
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
