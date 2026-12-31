// 「いまの場面」の中で、中身の代わりや下に出す札（板 Scene・SceneEdit）。
import type { ReactNode } from "react";

import { AlertIcon } from "./screen-state";
import { TalkIcon } from "./talk-icon";
import "./talk-load-state.css";

export const LedgerAlert = ({
  title,
  notes = [],
  children,
}: {
  title: string;
  notes?: readonly string[];
  // 次の一手。保存の失敗では主ボタンが引き受けるので、札には置かない
  children?: ReactNode;
}) => (
  <div role="alert" className="v2-talk-notice">
    <div className="v2-talk-notice-body">
      <span className="v2-talk-notice-icon">
        <AlertIcon />
      </span>
      <span className="v2-talk-notice-text">
        <span>{title}</span>
        {notes.map((note) => (
          <span key={note} className="v2-talk-notice-note">
            {note}
          </span>
        ))}
      </span>
    </div>
    {children && <div>{children}</div>}
  </div>
);

export const LedgerBlank = ({ title, lines }: { title: string; lines: readonly string[] }) => (
  <div className="v2-scene-blank">
    <span className="v2-scene-blank-icon">
      <TalkIcon name="bulb" />
    </span>
    <p className="v2-scene-blank-title">{title}</p>
    <p>
      {lines.map((line) => (
        <span key={line}>{line}</span>
      ))}
    </p>
  </div>
);

export const HomeLink = () => (
  <a className="v2-surface-btn" href="/">
    <span>ホームへ</span>
  </a>
);
